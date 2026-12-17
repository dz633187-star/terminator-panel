#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <WiFiUdp.h>
#include <time.h>
#include <esp_wireguard.h>
#include <lwip/ip_addr.h>
#include <lwip/netif.h>
#include <lwip/pbuf.h>
#include <lwip/udp.h>

#include "secrets.h"

static ESP8266WebServer server(80);
static WiFiUDP udp;
static wireguard_ctx_t wg_ctx = ESP_WIREGUARD_CONTEXT_DEFAULT();
static wireguard_config_t wg_config = ESP_WIREGUARD_CONFIG_DEFAULT();

static bool wgInitialized = false;
static bool wgConnected = false;
static unsigned long wgLastRetryMs = 0;
static unsigned long lastLogMs = 0;
static netif_output_fn origWgOutput = nullptr;
static volatile uint32_t wgTxPackets = 0;
static char wgLastTxDst[20] = "";

static err_t hookedWgOutput(struct netif *netif, struct pbuf *q, const ip4_addr_t *ipaddr) {
  wgTxPackets++;
  if (ipaddr) {
    snprintf(wgLastTxDst, sizeof(wgLastTxDst), "%u.%u.%u.%u",
             ip4_addr1(ipaddr), ip4_addr2(ipaddr), ip4_addr3(ipaddr), ip4_addr4(ipaddr));
  }
  return origWgOutput ? origWgOutput(netif, q, ipaddr) : ERR_IF;
}

static void blinkLed(int count, int onMs = 45, int offMs = 45) {
  for (int i = 0; i < count; i++) {
    digitalWrite(LED_BUILTIN, LOW);  // active low on D1 Mini
    delay(onMs);
    digitalWrite(LED_BUILTIN, HIGH);
    if (i + 1 < count) delay(offMs);
  }
}

static bool parseMacString(const String& raw, uint8_t out[6]) {
  String hex;
  hex.reserve(12);
  for (size_t i = 0; i < raw.length(); i++) {
    char c = raw[i];
    if (isxdigit(static_cast<unsigned char>(c))) {
      hex += static_cast<char>(tolower(static_cast<unsigned char>(c)));
    } else if (c == ':' || c == '-' || c == '.' || c == ' ') {
      continue;
    } else {
      return false;
    }
  }
  if (hex.length() != 12) return false;
  if (hex == "000000000000" || hex == "ffffffffffff") return false;
  for (int i = 0; i < 6; i++) {
    out[i] = static_cast<uint8_t>(strtoul(hex.substring(i * 2, i * 2 + 2).c_str(), nullptr, 16));
  }
  return true;
}

static String formatMac(const uint8_t mac[6]) {
  char buf[18];
  snprintf(buf, sizeof(buf), "%02x:%02x:%02x:%02x:%02x:%02x",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return String(buf);
}

static String extractJsonField(const String& body, const char* key) {
  String pat = String("\"") + key + "\"";
  int idx = body.indexOf(pat);
  if (idx < 0) return "";
  int colon = body.indexOf(':', idx + pat.length());
  if (colon < 0) return "";
  int p = colon + 1;
  while (p < static_cast<int>(body.length()) && isspace(static_cast<unsigned char>(body[p]))) p++;
  if (p >= static_cast<int>(body.length())) return "";
  if (body[p] == '"') {
    int endQ = body.indexOf('"', p + 1);
    return (endQ > p) ? body.substring(p + 1, endQ) : "";
  }
  int endVal = p;
  while (endVal < static_cast<int>(body.length()) && body[endVal] != ',' && body[endVal] != '}' && !isspace(static_cast<unsigned char>(body[endVal]))) {
    endVal++;
  }
  return body.substring(p, endVal);
}

static IPAddress getSubnetBroadcast() {
  IPAddress ip = WiFi.localIP();
  IPAddress mask = WiFi.subnetMask();
  return IPAddress(
    ip[0] | (~mask[0] & 0xFF),
    ip[1] | (~mask[1] & 0xFF),
    ip[2] | (~mask[2] & 0xFF),
    ip[3] | (~mask[3] & 0xFF)
  );
}

static void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type, X-Wol-Token");
}

static bool checkAuthToken(const String& body) {
  String expected = String(WOL_HTTP_TOKEN);
  expected.trim();
  if (expected.isEmpty()) return true;
  String supplied = server.hasArg("token") ? server.arg("token") : server.header("X-Wol-Token");
  if (supplied.isEmpty() && body.length() > 0) supplied = extractJsonField(body, "token");
  supplied.trim();
  return supplied == expected;
}

static void handleStatus() {
  sendCorsHeaders();
  bool wifiOk = (WiFi.status() == WL_CONNECTED);
  bool wgUp = (wgInitialized && wgConnected && esp_wireguard_peer_is_up(&wg_ctx) == ESP_OK);
  time_t handshake = 0;
  if (wgInitialized && wgConnected) {
    esp_wireguard_latest_handshake(&wg_ctx, &handshake);
  }
  IPAddress bcast = wifiOk ? getSubnetBroadcast() : IPAddress(255, 255, 255, 255);

  String json = "{";
  json += "\"ok\":true,";
  json += "\"device\":\"wemos-d1-mini-wol\",";
  json += "\"hostname\":\"" + String(DEVICE_HOSTNAME) + "\",";
  json += "\"wifiConnected\":" + String(wifiOk ? "true" : "false") + ",";
  json += "\"ssid\":\"" + String(WIFI_SSID) + "\",";
  json += "\"lanIp\":\"" + (wifiOk ? WiFi.localIP().toString() : String("")) + "\",";
  json += "\"subnetMask\":\"" + (wifiOk ? WiFi.subnetMask().toString() : String("")) + "\",";
  json += "\"broadcastIp\":\"" + bcast.toString() + "\",";
  json += "\"rssi\":" + String(wifiOk ? WiFi.RSSI() : 0) + ",";
  json += "\"mac\":\"" + WiFi.macAddress() + "\",";
  json += "\"wgInit\":" + String(wgInitialized ? "true" : "false") + ",";
  json += "\"wgUp\":" + String(wgUp ? "true" : "false") + ",";
  json += "\"wgIp\":\"" + String(WG_LOCAL_IP) + "\",";
  json += "\"wgEndpoint\":\"" + String(WG_ENDPOINT_IP) + ":" + String(WG_ENDPOINT_PORT) + "\",";
  json += "\"lastHandshake\":" + String(static_cast<unsigned long>(handshake)) + ",";
  json += "\"wgNetifUp\":" + String((wg_ctx.netif && netif_is_up(wg_ctx.netif)) ? "true" : "false") + ",";
  json += "\"wgLinkUp\":" + String((wg_ctx.netif && netif_is_link_up(wg_ctx.netif)) ? "true" : "false") + ",";
  json += "\"wgIsDefault\":" + String((wg_ctx.netif && netif_default == wg_ctx.netif) ? "true" : "false") + ",";
  json += "\"wgTxPackets\":" + String(wgTxPackets) + ",";
  json += "\"wgLastTxDst\":\"" + String(wgLastTxDst) + "\",";
  json += "\"uptimeSec\":" + String(millis() / 1000UL) + ",";
  json += "\"freeHeap\":" + String(ESP.getFreeHeap());
  json += "}";
  server.send(200, "application/json", json);
}

static void handleWgTest() {
  sendCorsHeaders();
  String targetHost = server.hasArg("host") ? server.arg("host") : "api.ipify.org";
  int targetPort = server.hasArg("port") ? server.arg("port").toInt() : 80;
  if (targetPort <= 0 || targetPort > 65535) targetPort = 80;

  WiFiClient client;
  client.setTimeout(4000);
  unsigned long t0 = millis();
  bool connected = client.connect(targetHost.c_str(), static_cast<uint16_t>(targetPort));
  String respBody = "";
  if (connected) {
    client.print(String("GET / HTTP/1.0\r\nHost: ") + targetHost + "\r\nConnection: close\r\n\r\n");
    unsigned long waitStart = millis();
    while (client.connected() && !client.available() && millis() - waitStart < 3500) {
      delay(10);
    }
    String raw = "";
    while (client.available()) {
      raw += static_cast<char>(client.read());
    }
    int hdrEnd = raw.indexOf("\r\n\r\n");
    respBody = (hdrEnd >= 0) ? raw.substring(hdrEnd + 4) : raw;
    respBody.trim();
    if (respBody.length() > 120) respBody = respBody.substring(0, 120);
    client.stop();
  }
  unsigned long ms = millis() - t0;

  String json = "{";
  json += "\"ok\":" + String(connected ? "true" : "false") + ",";
  json += "\"host\":\"" + targetHost + "\",";
  json += "\"port\":" + String(targetPort) + ",";
  json += "\"latencyMs\":" + String(ms) + ",";
  json += "\"wgTxPackets\":" + String(wgTxPackets) + ",";
  json += "\"response\":\"" + respBody + "\"";
  json += "}";
  server.send(connected ? 200 : 502, "application/json", json);
}

static void handleWake() {
  sendCorsHeaders();
  if (WiFi.status() != WL_CONNECTED) {
    server.send(503, "application/json", "{\"ok\":false,\"error\":\"Wi-Fi not connected\"}");
    return;
  }

  String body = server.arg("plain");
  if (!checkAuthToken(body)) {
    server.send(401, "application/json", "{\"ok\":false,\"error\":\"Unauthorized\"}");
    return;
  }

  String macStr = server.hasArg("mac") ? server.arg("mac") : extractJsonField(body, "mac");
  macStr.trim();
  uint8_t macBytes[6];
  if (!parseMacString(macStr, macBytes)) {
    server.send(400, "application/json", "{\"ok\":false,\"error\":\"Invalid MAC address\"}");
    return;
  }

  String portStr = server.hasArg("port") ? server.arg("port") : extractJsonField(body, "port");
  int reqPort = portStr.toInt();
  if (reqPort <= 0 || reqPort > 65535) reqPort = 9;

  String bcastStr = server.hasArg("broadcast") ? server.arg("broadcast") : extractJsonField(body, "broadcast");
  bcastStr.trim();

  uint8_t packet[102];
  memset(packet, 0xFF, 6);
  for (int i = 0; i < 16; i++) {
    memcpy(packet + 6 + i * 6, macBytes, 6);
  }

  IPAddress targets[3];
  int targetCount = 0;
  targets[targetCount++] = getSubnetBroadcast();
  targets[targetCount++] = IPAddress(255, 255, 255, 255);
  IPAddress customBcast;
  if (!bcastStr.isEmpty() && customBcast.fromString(bcastStr)) {
    targets[targetCount++] = customBcast;
  }

  int ports[3] = { reqPort, 9, 7 };
  int sentCount = 0;

  // Force all WoL UDP packets out via physical Wi-Fi LAN netif (never via WireGuard default route)
  struct netif* lanNetif = nullptr;
  IPAddress lanIp = WiFi.localIP();
  ip_addr_t lanIpAddr;
  IP_ADDR4(&lanIpAddr, lanIp[0], lanIp[1], lanIp[2], lanIp[3]);
  for (struct netif* n = netif_list; n != nullptr; n = n->next) {
    if (n == wg_ctx.netif) continue;
    if (ip4_addr_cmp(netif_ip4_addr(n), ip_2_ip4(&lanIpAddr))) {
      lanNetif = n;
      break;
    }
  }
  if (!lanNetif && wg_ctx.netif_default && wg_ctx.netif_default != wg_ctx.netif) {
    lanNetif = wg_ctx.netif_default;
  }

  struct udp_pcb* wolPcb = nullptr;
  if (lanNetif) {
    wolPcb = udp_new();
    if (wolPcb) {
      ip_set_option(wolPcb, SOF_BROADCAST);
      udp_bind(wolPcb, &lanIpAddr, 0);
      udp_bind_netif(wolPcb, lanNetif);
    }
  }

  for (int burst = 0; burst < 3; burst++) {
    for (int t = 0; t < targetCount; t++) {
      // Skip duplicates
      bool dupTarget = false;
      for (int prev = 0; prev < t; prev++) {
        if (targets[prev] == targets[t]) { dupTarget = true; break; }
      }
      if (dupTarget) continue;

      ip_addr_t dstAddr;
      IP_ADDR4(&dstAddr, targets[t][0], targets[t][1], targets[t][2], targets[t][3]);

      for (int p = 0; p < 3; p++) {
        bool dupPort = false;
        for (int pp = 0; pp < p; pp++) {
          if (ports[pp] == ports[p]) { dupPort = true; break; }
        }
        if (dupPort) continue;

        if (wolPcb && lanNetif) {
          struct pbuf* pb = pbuf_alloc(PBUF_TRANSPORT, sizeof(packet), PBUF_RAM);
          if (pb) {
            memcpy(pb->payload, packet, sizeof(packet));
            err_t err = udp_sendto_if(wolPcb, pb, &dstAddr, static_cast<u16_t>(ports[p]), lanNetif);
            pbuf_free(pb);
            if (err == ERR_OK) {
              sentCount++;
            }
          }
        } else if (udp.beginPacket(targets[t], static_cast<uint16_t>(ports[p]))) {
          udp.write(packet, sizeof(packet));
          if (udp.endPacket()) {
            sentCount++;
          }
        }
      }
    }
    if (burst < 2) delay(15);
  }

  if (wolPcb) {
    udp_remove(wolPcb);
    wolPcb = nullptr;
  }

  String cleanMac = formatMac(macBytes);
  Serial.printf("[WoL] Sent %d magic packets for %s (bcast=%s)\n",
                sentCount, cleanMac.c_str(), targets[0].toString().c_str());
  blinkLed(2, 40, 40);

  String json = "{";
  json += "\"ok\":" + String(sentCount > 0 ? "true" : "false") + ",";
  json += "\"mac\":\"" + cleanMac + "\",";
  json += "\"lanIp\":\"" + WiFi.localIP().toString() + "\",";
  json += "\"broadcast\":\"" + targets[0].toString() + "\",";
  json += "\"sent\":" + String(sentCount);
  json += "}";
  server.send(sentCount > 0 ? 200 : 500, "application/json", json);
}

static bool syncNtp(unsigned long timeoutMs = 15000) {
  configTime(0, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
  Serial.print("[NTP] Syncing time");
  unsigned long start = millis();
  while (time(nullptr) < 1700000000UL && millis() - start < timeoutMs) {
    delay(250);
    Serial.print(".");
  }
  time_t now = time(nullptr);
  if (now >= 1700000000UL) {
    Serial.printf("\n[NTP] OK epoch=%lu\n", static_cast<unsigned long>(now));
    return true;
  }
  Serial.println("\n[NTP] Timed out (will retry in background)");
  return false;
}

static void initAndConnectWireGuard() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (time(nullptr) < 1700000000UL) {
    if (!syncNtp(10000)) return;
  }

  if (!wgInitialized) {
    wg_config.private_key = WG_PRIVATE_KEY;
    wg_config.public_key = WG_PUBLIC_KEY;
    wg_config.endpoint = WG_ENDPOINT_IP;
    wg_config.port = WG_ENDPOINT_PORT;
    wg_config.address = WG_LOCAL_IP;
    wg_config.netmask = WG_NETMASK;
    wg_config.persistent_keepalive = WG_KEEPALIVE;

    esp_err_t initErr = esp_wireguard_init(&wg_config, &wg_ctx);
    if (initErr != ESP_OK) {
      Serial.printf("[WG] init failed: %d\n", static_cast<int>(initErr));
      return;
    }
    wgInitialized = true;
    Serial.println("[WG] Initialized");
  }

  if (!wgConnected) {
    esp_err_t connErr = esp_wireguard_connect(&wg_ctx);
    if (connErr == ESP_OK) {
      esp_err_t allowErr = esp_wireguard_add_allowed_ip(&wg_ctx, "0.0.0.0", "0.0.0.0");
      esp_wireguard_set_default(&wg_ctx);
      if (wg_ctx.netif && wg_ctx.netif->output != hookedWgOutput) {
        origWgOutput = wg_ctx.netif->output;
        wg_ctx.netif->output = hookedWgOutput;
      }
      wgConnected = true;
      Serial.printf("[WG] Connecting tunnel (%s -> %s:%u, allowAll=%d)...\n",
                    WG_LOCAL_IP, WG_ENDPOINT_IP, WG_ENDPOINT_PORT, static_cast<int>(allowErr));
    } else {
      Serial.printf("[WG] connect failed/retry: %d\n", static_cast<int>(connErr));
    }
  }
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, HIGH);

  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== Terminator Panel Wemos D1 Mini WoL ===");

  WiFi.mode(WIFI_STA);
  WiFi.hostname(DEVICE_HOSTNAME);
  WiFi.setSleepMode(WIFI_NONE_SLEEP);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  Serial.printf("[WiFi] Connecting to %s", WIFI_SSID);
  unsigned long wifiStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - wifiStart < 20000) {
    blinkLed(1, 30, 0);
    delay(450);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[WiFi] Connected! LAN IP=%s Mask=%s GW=%s RSSI=%d\n",
                  WiFi.localIP().toString().c_str(),
                  WiFi.subnetMask().toString().c_str(),
                  WiFi.gatewayIP().toString().c_str(),
                  WiFi.RSSI());
    initAndConnectWireGuard();
  } else {
    Serial.println("[WiFi] Initial connect timed out, continuing retry in loop()");
  }

  server.on("/", HTTP_GET, handleStatus);
  server.on("/status", HTTP_GET, handleStatus);
  server.on("/wgtest", HTTP_GET, handleWgTest);
  server.on("/wake", HTTP_GET, handleWake);
  server.on("/wake", HTTP_POST, handleWake);
  server.on("/", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(204); });
  server.on("/status", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(204); });
  server.on("/wake", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(204); });
  server.collectHeaders("X-Wol-Token");
  server.begin();
  Serial.println("[HTTP] Server started on port 80 (/status, /wake)");
}

void loop() {
  server.handleClient();

  unsigned long now = millis();
  if (WiFi.status() == WL_CONNECTED && !wgConnected && (now - wgLastRetryMs > 10000)) {
    wgLastRetryMs = now;
    initAndConnectWireGuard();
  }

  if (now - lastLogMs > 10000) {
    lastLogMs = now;
    bool wifiOk = (WiFi.status() == WL_CONNECTED);
    bool wgUp = (wgInitialized && wgConnected && esp_wireguard_peer_is_up(&wg_ctx) == ESP_OK);
    time_t hs = 0;
    if (wgInitialized && wgConnected) esp_wireguard_latest_handshake(&wg_ctx, &hs);
    Serial.printf("[STATE] wifi=%s ip=%s rssi=%d wgUp=%s wgIp=%s hs=%lu heap=%u\n",
                  wifiOk ? "OK" : "DOWN",
                  wifiOk ? WiFi.localIP().toString().c_str() : "-",
                  wifiOk ? WiFi.RSSI() : 0,
                  wgUp ? "UP" : "DOWN",
                  WG_LOCAL_IP,
                  static_cast<unsigned long>(hs),
                  ESP.getFreeHeap());
  }
  delay(2);
}
