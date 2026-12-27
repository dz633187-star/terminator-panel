const { getSessionId, handleApiError, recordDiagLog } = require('./security');

function normalizeAiBaseUrl(raw) {
  const base = String(raw || 'http://127.0.0.1:1234/v1').trim().replace(/\/+$/, '');
  return base.endsWith('/v1') ? base : `${base}/v1`;
}

async function callLlmCompletions({ baseUrl, apiKey, model, messages, useTools = true }) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body = {
    model: model || 'local-model',
    messages,
    temperature: 0.2,
  };
  if (useTools) {
    body.tools = [
      {
        type: 'function',
        function: {
          name: 'run_ssh_command',
          description: 'Execute a bash command on the connected Linux server via SSH and return stdout, stderr, and exit code.',
          parameters: {
            type: 'object',
            properties: {
              command: { type: 'string', description: 'Shell command to execute on the Linux server' },
            },
            required: ['command'],
          },
        },
      },
    ];
    body.tool_choice = 'auto';
  }

  let resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });

  if (!resp.ok && useTools && (resp.status === 400 || resp.status === 422)) {
    delete body.tools;
    delete body.tool_choice;
    resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`LLM API ${resp.status}: ${errText.slice(0, 300)}`);
  }
  return resp.json();
}

function extractThinkingAndReply(msg) {
  const thinkingParts = [];
  if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim()) {
    thinkingParts.push(msg.reasoning_content.trim());
  }
  if (typeof msg?.reasoning === 'string' && msg.reasoning.trim()) {
    thinkingParts.push(msg.reasoning.trim());
  }

  let cleanContent = typeof msg?.content === 'string' ? msg.content : '';
  cleanContent = cleanContent
    .replace(/<think>([\s\S]*?)<\/think>/gi, (_full, inner) => {
      const trimmed = String(inner || '').trim();
      if (trimmed) thinkingParts.push(trimmed);
      return '';
    })
    .trim();

  return {
    thinking: thinkingParts.join('\n\n'),
    cleanContent,
  };
}

function formatSshToolResult(command, execOut) {
  const code = Number(execOut?.code ?? 0);
  const stdoutText = String(execOut?.stdout || '').trim().slice(0, 4000);
  const stderrText = String(execOut?.stderr || '').trim().slice(0, 2000);
  const lines = [
    `Команда: \`${command}\``,
    `Статус: ${code === 0 ? 'УСПЕХ (exitCode=0)' : `ОШИБКА (exitCode=${code})`}`,
    `STDOUT:\n${stdoutText || '(пустой вывод)'}`,
  ];
  if (stderrText) {
    lines.push(`STDERR:\n${stderrText}`);
  }
  if (code !== 0) {
    lines.push('Внимание: команда завершилась с ошибкой. Проанализируй STDERR, объясни причину или предложи другую/исправленную команду. Не повторяй эту же команду без изменений.');
  } else if (!stdoutText && !stderrText) {
    lines.push('Внимание: команда завершилась с exitCode=0, но ничего не вывела. Проверь, действительно ли задача выполнена; если нужна информация, выбери другую подходящую команду и не повторяй эту же команду снова.');
  }
  return lines.join('\n');
}

function registerAiRoutes(app, { ssh, storage }) {
  app.get('/api/ai/models', async (req, res) => {
    try {
      const settings = storage.readSettings();
      const baseUrl = normalizeAiBaseUrl(req.query.baseUrl || settings.aiBaseUrl);
      const apiKey = String(req.query.apiKey ?? settings.aiApiKey ?? '').trim();
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const resp = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(8000) });
      if (!resp.ok) {
        const txt = await resp.text();
        return res.status(resp.status).json({ ok: false, error: txt || `HTTP ${resp.status}` });
      }
      const data = await resp.json();
      const models = (data.data || []).map((m) => m.id).filter(Boolean);
      res.json({ ok: true, models });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/ai/chat', async (req, res) => {
    const sessionId = getSessionId(req);
    const s = ssh.getSession(sessionId);
    if (!s.connected) {
      return res.status(401).json({ ok: false, code: 'NOT_CONNECTED', error: 'Сначала подключитесь по SSH к серверу' });
    }

    const isStreaming = Boolean(req.body?.stream) || String(req.headers.accept || '').includes('application/x-ndjson');
    const emit = (payload) => {
      if (!isStreaming) return;
      res.write(JSON.stringify({ ts: Date.now(), ...payload }) + '\n');
    };

    try {
      const settings = storage.readSettings();
      const baseUrl = normalizeAiBaseUrl(settings.aiBaseUrl);
      const apiKey = String(settings.aiApiKey || '').trim();
      const model = String(settings.aiModel || '').trim();
      const autoExec = settings.aiAutoExec !== false;

      const userMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
      const approvedCommand = req.body?.approvedCommand ? String(req.body.approvedCommand) : null;

      if (isStreaming) {
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
      }

      const sysPrompt = {
        role: 'system',
        content:
          `Ты — AI-ассистент системного администратора Linux-сервера (${s.config.username}@${s.config.host}). ` +
          `У тебя есть инструмент run_ssh_command для выполнения bash-команд на сервере. ` +
          `Если модель не поддерживает function calling, напиши ровно одну строку с РЕАЛЬНОЙ командой Linux, например: [RUN: df -h]. ` +
          `Никогда не пиши слово-заглушку "command" или "команда" вместо реальной команды и никогда не выдумывай exitCode, STDOUT или STDERR — результат пришлёт сервер. ` +
          `После каждой команды внимательно анализируй exitCode, STDOUT и STDERR. Если команда завершилась с ошибкой или дала пустой вывод, не повторяй её заново — объясни проблему или подбери другую команду. ` +
          `Выполняй запросы пользователя (apt/sudo, логи, docker, диски, сервисы), проверяй результат и отвечай кратко на русском языке.`,
      };

      const conversation = [sysPrompt, ...userMessages];
      const executedSteps = [];
      const executedCommands = new Set();
      for (const um of userMessages) {
        if (typeof um?.content === 'string') {
          const prevMatch = um.content.match(/Результат (?:выполнения )?команды `([^`]+)`/);
          if (prevMatch) executedCommands.add(prevMatch[1].trim());
        }
      }

      const PLACEHOLDER_CMDS = new Set(['', 'command', 'cmd', 'команда', 'ваша команда', 'bash', 'shell', '...', '<command>', '<команда>']);
      let placeholderRetries = 0;
      let repeatRetries = 0;

      if (approvedCommand) {
        emit({ type: 'command_start', step: 0, command: approvedCommand, approved: true });
        const t0 = Date.now();
        let execOut;
        try {
          execOut = await ssh.exec(approvedCommand, 60000, sessionId);
        } catch (err) {
          execOut = { code: 1, stdout: '', stderr: err.message };
        }
        const durationMs = Date.now() - t0;
        const outText = formatSshToolResult(approvedCommand, execOut);
        executedCommands.add(approvedCommand.trim());
        executedSteps.push({ command: approvedCommand, code: execOut.code, stdout: execOut.stdout, stderr: execOut.stderr, durationMs });
        emit({
          type: 'command_done',
          step: 0,
          command: approvedCommand,
          code: execOut.code,
          stdout: execOut.stdout,
          stderr: execOut.stderr,
          durationMs,
        });
        conversation.push({ role: 'user', content: outText });
      }

      for (let step = 0; step < 6; step++) {
        emit({ type: 'step', step: step + 1, message: `Шаг ${step + 1}: запрос к модели (${model || 'auto'})...` });
        const completion = await callLlmCompletions({ baseUrl, apiKey, model, messages: conversation });
        const msg = completion.choices?.[0]?.message;
        if (!msg) throw new Error('Пустой ответ от LLM API');

        const { thinking, cleanContent } = extractThinkingAndReply(msg);
        if (thinking) {
          emit({ type: 'thinking', step: step + 1, text: thinking });
        }

        const toolCall = msg.tool_calls?.[0];
        let cmdToRun = null;
        const textForRunMatch = cleanContent || (typeof msg.content === 'string' ? msg.content : '');

        if (toolCall && toolCall.function?.name === 'run_ssh_command') {
          try {
            const args = JSON.parse(toolCall.function.arguments || '{}');
            cmdToRun = args.command;
          } catch (_) {}
        } else if (textForRunMatch) {
          const runMatch = textForRunMatch.match(/\[RUN:\s*([^\]]+)\]/i);
          if (runMatch) cmdToRun = runMatch[1].trim();
        }

        if (cmdToRun && PLACEHOLDER_CMDS.has(String(cmdToRun).trim().toLowerCase())) {
          if (placeholderRetries < 1) {
            placeholderRetries += 1;
            emit({ type: 'step', step: step + 1, message: 'Повтор запроса: модель вернула шаблон вместо реальной команды...' });
            conversation.push({ role: 'assistant', content: msg.content || '' });
            conversation.push({
              role: 'user',
              content: 'Укажи конкретную bash-команду Linux (например, df -h), а не слово "command", и не выдумывай STDOUT/exitCode.',
            });
            continue;
          }
          cmdToRun = null;
        }

        if (cmdToRun && executedCommands.has(String(cmdToRun).trim())) {
          const dupCmd = String(cmdToRun).trim();
          if (repeatRetries < 1) {
            repeatRetries += 1;
            emit({ type: 'step', step: step + 1, message: `Повтор запроса: команда "${dupCmd}" уже выполнялась...` });
            const repeatWarning = `Команда \`${dupCmd}\` уже выполнялась ранее и её результат уже получен выше. Не повторяй ту же команду! Проанализируй результат и либо предложи ДРУГУЮ команду, либо дай итоговый ответ пользователю.`;
            if (toolCall) {
              conversation.push(msg);
              conversation.push({ role: 'tool', tool_call_id: toolCall.id, content: repeatWarning });
            } else {
              conversation.push({ role: 'assistant', content: msg.content || '' });
              conversation.push({ role: 'user', content: repeatWarning });
            }
            continue;
          }

          emit({ type: 'step', step: step + 1, message: 'Остановка повтора команды, формирование итогового ответа...' });
          const summaryCompletion = await callLlmCompletions({
            baseUrl,
            apiKey,
            model,
            messages: [
              ...conversation,
              {
                role: 'user',
                content: 'Больше не вызывай команды. Кратко проанализируй полученные выше результаты и ответь пользователю на русском языке.',
              },
            ],
            useTools: false,
          });
          const summaryMsg = summaryCompletion.choices?.[0]?.message;
          const parsedSummary = extractThinkingAndReply(summaryMsg || {});
          const forcedReply = parsedSummary.cleanContent || summaryMsg?.content || 'Не удалось подобрать другую команду. Проверьте вывод уже выполненных команд выше.';
          if (isStreaming) {
            emit({ type: 'done', reply: forcedReply, steps: executedSteps });
            return res.end();
          }
          return res.json({ ok: true, reply: forcedReply, steps: executedSteps });
        }

        const cleanNote = (cleanContent || '')
          .replace(/\[RUN:\s*[^\]]+\]/gi, '')
          .replace(/\[COMMAND EXECUTED SUCCESSFULLY\]/gi, '')
          .trim();
        const isFabricatedOutput = /exitCode\s*=|^\s*STDOUT:/im.test(cleanNote);

        if (cmdToRun && cleanNote && !isFabricatedOutput) {
          emit({ type: 'thought_note', step: step + 1, text: cleanNote });
        }

        if (!cmdToRun) {
          const finalReply = cleanContent || msg.content || '';
          if (isStreaming) {
            emit({ type: 'done', reply: finalReply, steps: executedSteps });
            return res.end();
          }
          return res.json({
            ok: true,
            reply: finalReply,
            steps: executedSteps,
          });
        }

        if (!autoExec) {
          const approvalReply = cleanNote && !isFabricatedOutput ? cleanNote : '';
          if (isStreaming) {
            emit({ type: 'needs_approval', pendingCommand: cmdToRun, reply: approvalReply, steps: executedSteps });
            return res.end();
          }
          return res.json({
            ok: true,
            needsApproval: true,
            pendingCommand: cmdToRun,
            reply: approvalReply,
            steps: executedSteps,
          });
        }

        emit({ type: 'command_start', step: step + 1, command: cmdToRun });
        const t0 = Date.now();
        let execOut;
        try {
          execOut = await ssh.exec(cmdToRun, 60000, sessionId);
        } catch (err) {
          execOut = { code: 1, stdout: '', stderr: err.message };
        }
        const durationMs = Date.now() - t0;

        executedCommands.add(String(cmdToRun).trim());
        executedSteps.push({ command: cmdToRun, code: execOut.code, stdout: execOut.stdout, stderr: execOut.stderr, durationMs });
        emit({
          type: 'command_done',
          step: step + 1,
          command: cmdToRun,
          code: execOut.code,
          stdout: execOut.stdout,
          stderr: execOut.stderr,
          durationMs,
        });
        const toolResult = formatSshToolResult(cmdToRun, execOut);

        if (toolCall) {
          conversation.push(msg);
          conversation.push({ role: 'tool', tool_call_id: toolCall.id, content: toolResult });
        } else {
          conversation.push({ role: 'assistant', content: msg.content });
          conversation.push({ role: 'user', content: toolResult });
        }
      }

      const limitReply = 'Достигнут лимит шагов выполнения команд за один запрос.';
      if (isStreaming) {
        emit({ type: 'done', reply: limitReply, steps: executedSteps });
        return res.end();
      }
      res.json({
        ok: true,
        reply: limitReply,
        steps: executedSteps,
      });
    } catch (err) {
      recordDiagLog('error', 'ai', err.message || 'Ошибка AI-агента');
      if (isStreaming && res.headersSent) {
        emit({ type: 'error', error: err.message || 'Ошибка AI-агента' });
        return res.end();
      }
      if (err && err.code === 'STORAGE_CORRUPT') {
        return handleApiError(res, err);
      }
      res.status(500).json({ ok: false, error: err.message || 'Ошибка AI-агента' });
    }
  });
}

module.exports = {
  normalizeAiBaseUrl,
  callLlmCompletions,
  extractThinkingAndReply,
  formatSshToolResult,
  registerAiRoutes,
};
