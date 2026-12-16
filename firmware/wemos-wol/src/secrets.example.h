#pragma once

// Wi-Fi settings
#define WIFI_SSID "YOUR_WIFI_SSID"
#define WIFI_PASS "YOUR_WIFI_PASSWORD"
#define DEVICE_HOSTNAME "terminator-wol"

// WireGuard settings (from your .conf file)
#define WG_PRIVATE_KEY "YOUR_WG_PRIVATE_KEY"
#define WG_PUBLIC_KEY "YOUR_PEER_PUBLIC_KEY"
#define WG_ENDPOINT_IP "YOUR_SERVER_PUBLIC_IP"
#define WG_ENDPOINT_PORT 51820
#define WG_LOCAL_IP "10.0.0.6"
#define WG_NETMASK "255.255.255.0"
#define WG_KEEPALIVE 21

// Optional HTTP token for /wake (leave empty "" to allow LAN/WG subnet requests without token)
#define WOL_HTTP_TOKEN ""
