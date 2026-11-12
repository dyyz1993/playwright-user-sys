(function () {
  'use strict';
  console.log('DIY app entered');

  var elements = {
    sessionId: document.getElementById('sessionId'),
    token: document.getElementById('token'),
    wsHost: document.getElementById('wsHost'),
    connect: document.getElementById('connectButton'),
    disconnect: document.getElementById('disconnectButton'),
    url: document.getElementById('urlInput'),
    navigate: document.getElementById('navigateButton'),
    back: document.getElementById('backButton'),
    forward: document.getElementById('forwardButton'),
    reload: document.getElementById('reloadButton'),
    remoteClipboard: document.getElementById('remoteClipboard'),
    copyRemote: document.getElementById('copyRemoteButton'),
    pasteInput: document.getElementById('pasteInput'),
    paste: document.getElementById('pasteButton'),
    keyInput: document.getElementById('keyInput'),
    ctrl: document.getElementById('ctrlKey'),
    shift: document.getElementById('shiftKey'),
    alt: document.getElementById('altKey'),
    meta: document.getElementById('metaKey'),
    keyDown: document.getElementById('keyDownButton'),
    keyUp: document.getElementById('keyUpButton'),
    keyPress: document.getElementById('keyPressButton'),
    screen: document.getElementById('screen'),
    emptyState: document.getElementById('emptyState'),
    tabBar: document.getElementById('tabBar'),
    eventsStatus: document.getElementById('eventsStatus'),
    streamStatus: document.getElementById('streamStatus'),
    frameSize: document.getElementById('frameSize'),
    throughput: document.getElementById('throughput'),
    renderLatency: document.getElementById('renderLatency'),
    eventLog: document.getElementById('eventLog')
  };

  var streamSocket = null;
  var eventsSocket = null;
  var statsTimer = null;
  var loadedFrameUrl = null;
  var activeFrameUrls = [];
  var intentionalClose = false;
  var lastMouseMoveAt = 0;
  var latestConfig = null;
  var latestTabs = [];
  var statsWindow = {
    startedAt: performance.now(),
    frames: 0,
    bytes: 0,
    renderSamples: []
  };

  function setText(element, value) {
    if (element) element.textContent = value;
  }

  function setStatus(element, value, healthy) {
    if (!element) return;
    element.textContent = value;
    element.classList.toggle('ok', healthy === true);
    element.classList.toggle('bad', healthy === false);
  }

  function log(message) {
    if (!elements.eventLog) return;
    var line = new Date().toLocaleTimeString() + ' ' + message;
    elements.eventLog.textContent = elements.eventLog.textContent
      ? line + '\n' + elements.eventLog.textContent
      : line;
    if (elements.eventLog.textContent.length > 12000) {
      elements.eventLog.textContent = elements.eventLog.textContent.slice(0, 12000);
    }
  }

  function logJson(label, value) {
    try {
      log(label + ' ' + JSON.stringify(value).slice(0, 500));
    } catch (error) {
      log(label + ' (unserializable)');
    }
  }

  function normalizeHost(value) {
    var host = String(value || '').trim().replace(/\/+$/, '');
    if (!host) host = window.location.host || 'localhost:3000';
    if (/^wss?:\/\//i.test(host)) return host;
    if (/^https?:\/\//i.test(host)) return host.replace(/^http/i, 'ws');
    var secure = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    return secure + host;
  }

  function websocketUrl(path) {
    var base = normalizeHost(elements.wsHost.value);
    var suffix = path + '?token=' + encodeURIComponent(elements.token.value);
    return base.replace(/\/+$/, '') + suffix;
  }

  function readParameters() {
    var params = new URLSearchParams(window.location.search);
    if (params.get('sessionId')) elements.sessionId.value = params.get('sessionId');
    if (params.get('token')) elements.token.value = params.get('token');
    if (params.get('wsHost')) elements.wsHost.value = params.get('wsHost');
    return params.get('autoConnect') === '1';
  }

  function requireConnectionFields() {
    if (!elements.sessionId.value.trim()) {
      log('缺少 sessionId');
      elements.sessionId.focus();
      return false;
    }
    if (!elements.token.value.trim()) {
      log('缺少 token 或 apiKey');
      elements.token.focus();
      return false;
    }
    return true;
  }

  function sendEvent(payload, quiet) {
    if (!eventsSocket || eventsSocket.readyState !== WebSocket.OPEN) {
      if (!quiet) log('控制通道未打开，已丢弃: ' + payload.type);
      return false;
    }
    eventsSocket.send(JSON.stringify(payload));
    if (!quiet && payload.type !== 'mousemove' && payload.type !== 'event') {
      logJson('→', payload);
    }
    return true;
  }

  function disconnect(reason) {
    intentionalClose = true;
    if (statsTimer) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
    if (streamSocket) streamSocket.close(1000, 'client disconnect');
    if (eventsSocket) eventsSocket.close(1000, 'client disconnect');
    streamSocket = null;
    eventsSocket = null;
    activeFrameUrls.forEach(function (url) {
      URL.revokeObjectURL(url);
    });
    activeFrameUrls = [];
    loadedFrameUrl = null;
    elements.screen.removeAttribute('src');
    elements.emptyState.classList.add('visible');
    elements.connect.disabled = false;
    elements.disconnect.disabled = true;
    setStatus(elements.streamStatus, reason || '未连接', false);
    setStatus(elements.eventsStatus, reason || '未连接', false);
    setText(elements.throughput, '-');
    setText(elements.renderLatency, '-');
    log(reason ? '已断开: ' + reason : '已断开');
  }

  function sendStreamStats() {
    if (!streamSocket || streamSocket.readyState !== WebSocket.OPEN) return;
    var elapsedMs = Math.max(1, performance.now() - statsWindow.startedAt);
    var renderMs = statsWindow.renderSamples.length
      ? Math.round(statsWindow.renderSamples.reduce(function (total, value) {
          return total + value;
        }, 0) / statsWindow.renderSamples.length)
      : 0;
    var payload = {
      type: 'streamStats',
      stats: {
        fps: Math.max(0, Math.round(statsWindow.frames * 1000 / elapsedMs)),
        kbps: Math.max(0, Math.round(statsWindow.bytes * 8 / elapsedMs)),
        renderMs: renderMs,
        bufferedBytes: streamSocket.bufferedAmount || 0
      }
    };
    streamSocket.send(JSON.stringify(payload));
    setText(elements.throughput, payload.stats.fps + ' / ' + payload.stats.kbps);
    setText(elements.renderLatency, renderMs + ' ms');
    statsWindow.startedAt = performance.now();
    statsWindow.frames = 0;
    statsWindow.bytes = 0;
    statsWindow.renderSamples = [];
  }

  function detectImageMime(buffer) {
    var bytes = new Uint8Array(buffer);
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return 'image/webp';
    }
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
    return 'image/jpeg';
  }

  function renderBinaryFrame(data) {
    var receivedAt = performance.now();
    var blob = new Blob([data], { type: detectImageMime(data) });
    var frameUrl = URL.createObjectURL(blob);
    var currentUrl = frameUrl;
    var previousUrls = activeFrameUrls.slice();
    activeFrameUrls.push(frameUrl);
    loadedFrameUrl = frameUrl;
    elements.screen.onload = function () {
      previousUrls.forEach(function (url) {
        if (url !== currentUrl) URL.revokeObjectURL(url);
      });
      activeFrameUrls = activeFrameUrls.filter(function (url) {
        return url === currentUrl;
      });
      setText(elements.frameSize, elements.screen.naturalWidth + ' × ' + elements.screen.naturalHeight);
      statsWindow.renderSamples.push(performance.now() - receivedAt);
    };
    elements.screen.src = frameUrl;
    elements.emptyState.classList.remove('visible');
    statsWindow.frames += 1;
    statsWindow.bytes += data.byteLength || 0;
  }

  function connectStream() {
    setStatus(elements.streamStatus, '连接中…', true);
    streamSocket = new WebSocket(websocketUrl('/ws/' + encodeURIComponent(elements.sessionId.value.trim()) + '/stream'));
    streamSocket.binaryType = 'arraybuffer';

    streamSocket.onopen = function () {
      setStatus(elements.streamStatus, '已连接', true);
      statsWindow.startedAt = performance.now();
      statsWindow.frames = 0;
      statsWindow.bytes = 0;
      statsWindow.renderSamples = [];
      if (statsTimer) clearInterval(statsTimer);
      statsTimer = setInterval(sendStreamStats, 2000);
      log('画面通道已打开');
    };

    streamSocket.onmessage = function (messageEvent) {
      if (messageEvent.data instanceof ArrayBuffer) {
        renderBinaryFrame(messageEvent.data);
        return;
      }
      var payload;
      try {
        payload = JSON.parse(String(messageEvent.data));
      } catch (error) {
        log('画面通道收到无法解析的文本消息');
        return;
      }
      if (payload.type === 'streamAdapted') {
        logJson('画面自适应', payload.config);
      } else if (payload.type === 'sessionEnded') {
        disconnect('会话已结束: ' + ((payload.data && payload.data.reason) || 'unknown'));
      } else {
        logJson('画面通道消息', payload);
      }
    };

    streamSocket.onerror = function () {
      setStatus(elements.streamStatus, '连接错误', false);
      log('画面通道错误');
    };

    streamSocket.onclose = function (closeEvent) {
      setStatus(elements.streamStatus, '已关闭 ' + closeEvent.code, false);
      log('画面通道关闭: ' + closeEvent.code + ' ' + (closeEvent.reason || ''));
      if (!intentionalClose) disconnect('画面通道关闭');
    };
  }

  function tabTitle(tab) {
    var title = tab.title || tab.url || tab.id || 'Untitled';
    if (title.length > 42) return title.slice(0, 41) + '…';
    return title;
  }

  function renderTabs() {
    elements.tabBar.textContent = '';
    var createButton = document.createElement('button');
    createButton.type = 'button';
    createButton.className = 'create-tab';
    createButton.textContent = '新建标签页';
    createButton.addEventListener('click', function () {
      sendEvent({ type: 'tab', action: 'create' });
    });
    elements.tabBar.appendChild(createButton);
    if (!latestTabs.length) {
      var empty = document.createElement('span');
      empty.className = 'empty-tabs';
      empty.textContent = '没有可见标签页';
      elements.tabBar.appendChild(empty);
      return;
    }
    latestTabs.forEach(function (tab) {
      var item = document.createElement('div');
      item.className = 'tab' + (tab.active ? ' active' : '');
      item.setAttribute('role', 'tab');
      item.setAttribute('tabindex', '0');
      item.title = (tab.title || '') + '\n' + (tab.url || '');
      var title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tabTitle(tab);
      var url = document.createElement('span');
      url.className = 'tab-url';
      url.textContent = tab.url || tab.id || '';
      item.appendChild(title);
      item.appendChild(url);
      item.addEventListener('click', function () {
        sendEvent({ type: 'tab', action: 'switch', tabId: tab.id });
      });
      var close = document.createElement('button');
      close.type = 'button';
      close.textContent = '关闭';
      close.setAttribute('aria-label', '关闭标签页 ' + tabTitle(tab));
      close.addEventListener('click', function (clickEvent) {
        clickEvent.stopPropagation();
        sendEvent({ type: 'tab', action: 'close', tabId: tab.id });
      });
      item.appendChild(close);
      elements.tabBar.appendChild(item);
    });
  }

  function handleEventsMessage(raw) {
    var message;
    try {
      message = JSON.parse(String(raw));
    } catch (error) {
      log('控制通道收到无法解析的消息');
      return;
    }
    switch (message.type) {
      case 'configSync':
        latestConfig = message.config || null;
        logJson('配置同步', latestConfig);
        break;
      case 'tabList':
        latestTabs = Array.isArray(message.tabs) ? message.tabs : [];
        renderTabs();
        log('收到 ' + latestTabs.length + ' 个标签页');
        break;
      case 'navigationChanged':
        var url = message.event && message.event.url ? message.event.url : (message.url || '');
        if (url) elements.url.value = url;
        log('远端导航: ' + url);
        break;
      case 'clipboard':
        var text = message.event && typeof message.event.text === 'string'
          ? message.event.text
          : (message.text || '');
        elements.remoteClipboard.value = text;
        log('远端剪贴板更新，长度 ' + text.length);
        break;
      case 'response':
        logJson('响应 ' + (message.requestType || 'unknown'), message.data);
        break;
      case 'sessionEnded':
        disconnect('会话已结束: ' + ((message.data && message.data.reason) || 'unknown'));
        break;
      default:
        logJson('控制消息', message);
    }
  }

  function connectEvents() {
    setStatus(elements.eventsStatus, '连接中…', true);
    eventsSocket = new WebSocket(websocketUrl('/ws/' + encodeURIComponent(elements.sessionId.value.trim()) + '/events'));

    eventsSocket.onopen = function () {
      setStatus(elements.eventsStatus, '已连接', true);
      log('控制通道已打开');
      sendEvent({ type: 'tab', action: 'list' }, true);
    };

    eventsSocket.onmessage = function (messageEvent) {
      handleEventsMessage(messageEvent.data);
    };

    eventsSocket.onerror = function () {
      setStatus(elements.eventsStatus, '连接错误', false);
      log('控制通道错误');
    };

    eventsSocket.onclose = function (closeEvent) {
      setStatus(elements.eventsStatus, '已关闭 ' + closeEvent.code, false);
      log('控制通道关闭: ' + closeEvent.code + ' ' + (closeEvent.reason || ''));
      if (!intentionalClose) disconnect('控制通道关闭');
    };
  }

  function connect() {
    if (!requireConnectionFields()) return;
    if (streamSocket || eventsSocket) disconnect('重新连接前清理');
    intentionalClose = false;
    latestTabs = [];
    latestConfig = null;
    elements.eventLog.textContent = '';
    elements.connect.disabled = true;
    elements.disconnect.disabled = false;
    connectStream();
    connectEvents();
    log('开始连接 ' + normalizeHost(elements.wsHost.value));
  }

  function mapRemotePoint(clientX, clientY) {
    if (!elements.screen.naturalWidth || !elements.screen.naturalHeight) return null;
    var bounds = elements.screen.getBoundingClientRect();
    var scale = Math.min(bounds.width / elements.screen.naturalWidth, bounds.height / elements.screen.naturalHeight);
    var renderedWidth = elements.screen.naturalWidth * scale;
    var renderedHeight = elements.screen.naturalHeight * scale;
    var offsetX = (bounds.width - renderedWidth) / 2;
    var offsetY = (bounds.height - renderedHeight) / 2;
    var x = (clientX - bounds.left - offsetX) / scale;
    var y = (clientY - bounds.top - offsetY) / scale;
    if (x < 0 || y < 0 || x > elements.screen.naturalWidth || y > elements.screen.naturalHeight) return null;
    return { x: Math.round(x), y: Math.round(y) };
  }

  function sendMappedEvent(type, clientX, clientY, extra) {
    var point = mapRemotePoint(clientX, clientY);
    if (!point) return false;
    var payload = Object.assign({ type: type, x: point.x, y: point.y }, extra || {});
    return sendEvent(payload, type === 'mousemove');
  }

  function bindInputBridge() {
    elements.screen.addEventListener('pointermove', function (event) {
      var now = performance.now();
      if (now - lastMouseMoveAt < 24) return;
      lastMouseMoveAt = now;
      sendMappedEvent('mousemove', event.clientX, event.clientY);
    });

    elements.screen.addEventListener('pointerdown', function (event) {
      event.preventDefault();
      elements.screen.focus({ preventScroll: true });
      sendMappedEvent('mousedown', event.clientX, event.clientY, { clickCount: 1 });
    });

    elements.screen.addEventListener('pointerup', function (event) {
      sendMappedEvent('mouseup', event.clientX, event.clientY, { clickCount: 1 });
    });

    elements.screen.addEventListener('click', function (event) {
      sendMappedEvent('click', event.clientX, event.clientY, { clickCount: event.detail || 1 });
    });

    elements.screen.addEventListener('wheel', function (event) {
      event.preventDefault();
      sendEvent({
        type: 'wheel',
        deltaX: event.deltaMode === 1 ? event.deltaX * 16 : event.deltaX,
        deltaY: event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      }, true);
    }, { passive: false });

    elements.screen.addEventListener('keydown', function (event) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.key === 'Dead' || event.key === 'Unidentified') return;
      sendEvent({
        type: 'keydown',
        key: event.key,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey
      }, true);
    });

    elements.screen.addEventListener('keyup', function (event) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.key === 'Dead' || event.key === 'Unidentified') return;
      sendEvent({
        type: 'keyup',
        key: event.key,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey
      }, true);
    });
  }

  function modifierState() {
    return {
      ctrlKey: elements.ctrl.checked,
      shiftKey: elements.shift.checked,
      altKey: elements.alt.checked,
      metaKey: elements.meta.checked
    };
  }

  function sendExplicitKey(type) {
    var key = elements.keyInput.value;
    if (!key) {
      log('缺少 key 名称');
      return;
    }
    var payload = Object.assign({ type: type, key: key }, modifierState());
    sendEvent(payload);
  }

  function sendKeyPress() {
    var modifiers = modifierState();
    var hasBlockingModifier = modifiers.ctrlKey || modifiers.altKey || modifiers.metaKey;
    if (hasBlockingModifier) {
      sendExplicitKey('keydown');
      return;
    }
    sendExplicitKey('keydown');
    sendExplicitKey('keyup');
  }

  function navigate(url) {
    var normalizedUrl = String(url || '').trim();
    if (!normalizedUrl) {
      log('缺少导航 URL');
      return;
    }
    if (!/^https?:\/\//i.test(normalizedUrl) && !/^(about|data|file):/i.test(normalizedUrl)) {
      normalizedUrl = 'https://' + normalizedUrl;
    }
    elements.url.value = normalizedUrl;
    sendEvent({ type: 'navigate', data: { url: normalizedUrl } });
  }

  function bindControls() {
    elements.connect.addEventListener('click', connect);
    elements.disconnect.addEventListener('click', function () {
      disconnect('手动断开');
    });

    elements.navigate.addEventListener('click', function () {
      navigate(elements.url.value);
    });
    elements.url.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') navigate(elements.url.value);
    });
    elements.back.addEventListener('click', function () {
      sendEvent({ type: 'goBack' });
    });
    elements.forward.addEventListener('click', function () {
      sendEvent({ type: 'goForward' });
    });
    elements.reload.addEventListener('click', function () {
      sendEvent({ type: 'reload' });
    });

    elements.copyRemote.addEventListener('click', function () {
      var text = elements.remoteClipboard.value;
      if (!text) {
        log('远端剪贴板为空');
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          log('已复制远端内容到本地剪贴板');
        }, function (error) {
          log('本地复制失败: ' + error.message);
        });
      } else {
        log('当前浏览器不支持 Clipboard API');
      }
    });

    elements.paste.addEventListener('click', function () {
      var text = elements.pasteInput.value;
      if (!text) {
        log('粘贴内容为空');
        return;
      }
      sendEvent({ type: 'paste', data: { text: text } });
    });

    elements.keyDown.addEventListener('click', function () {
      sendExplicitKey('keydown');
    });
    elements.keyUp.addEventListener('click', function () {
      sendExplicitKey('keyup');
    });
    elements.keyPress.addEventListener('click', sendKeyPress);
  }

  function init() {
    var autoConnect = readParameters();
    bindInputBridge();
    try {
      bindControls();
    } catch (error) {
      log('界面绑定失败: ' + error.message);
      throw error;
    }
    log('DIY viewer 示例就绪；协议实现仅使用浏览器 WebSocket 和 DOM API。');
    if (autoConnect && requireConnectionFields()) connect();
  }

  init();
})();
