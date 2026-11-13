(function () {
  'use strict';

  var HOME_URL = 'about:blank';
  var elements = {};
  [
    'sessionId',
    'token',
    'wsHost',
    'connectionForm',
    'connectButton',
    'reconnectButton',
    'disconnectButton',
    'tabStrip',
    'backButton',
    'forwardButton',
    'reloadButton',
    'homeButton',
    'findButton',
    'omniboxForm',
    'omnibox',
    'goButton',
    'zoomOutButton',
    'zoomInButton',
    'zoomResetButton',
    'fullscreenButton',
    'viewport',
    'emptyState',
    'screen',
    'inputBridge',
    'copyRemoteButton',
    'cutRemoteButton',
    'pasteRemoteButton',
    'clipboardStatus',
    'visibleInput',
    'insertTextButton',
    'replaceTextButton',
    'inputStatus',
    'streamStatus',
    'eventsStatus',
    'fpsStatus',
    'throughputStatus',
    'frameStatus',
    'urlStatus',
    'alertStatus',
    'clipboardHistoryButton',
    'clipboardHistoryPanel',
    'clipboardHistoryList',
    'clipboardClearButton',
    'uploadButton',
    'uploadFileInput',
    'uploadPanel',
    'uploadChooseButton',
    'uploadConfirmButton',
    'uploadCancelButton',
    'uploadFileName',
    'uploadStatus',
    'pageFindPanel',
    'pageFindInput',
    'pageFindPrevButton',
    'pageFindNextButton',
    'pageFindClearButton',
    'pageFindStatus',
    'formControlPanel',
    'remoteSelectControl',
    'remoteColorControl',
    'formControlStatus',
    'remoteDialogOverlay',
    'remoteDialogMessage',
    'remoteDialogPrompt',
    'remoteDialogAccept',
    'remoteDialogDismiss',
  ].forEach(function (id) {
    elements[id] = document.getElementById(id);
  });

  var streamSocket = null;
  var eventsSocket = null;
  var connectionGeneration = 0;
  var statsTimer = null;
  var intentionalClose = false;
  var canControl = false;
  var latestTabs = [];
  var activeTabId = null;
  var remoteUrl = '';
  var zoomPercent = 100;
  var lastMouseMoveAt = 0;
  var remotePointerDown = false;
  var requestSequence = 0;
  var pendingRequests = new Map();
  var clipboardCapture = null;
  var clipboardHistory = [];
  var pendingUploadFiles = null;
  var pendingFileChooser = null;
  var activeRemoteDialog = null;
  var focusedFormControl = null;
  var activeRawKeys = new Set();
  var activeFrameUrls = [];
  var statsWindow = { startedAt: performance.now(), frames: 0, bytes: 0 };

  function alertMessage(message, isError) {
    if (!elements.alertStatus) return;
    elements.alertStatus.textContent = message || '';
    elements.alertStatus.classList.toggle('bad', isError !== false);
  }

  function setStatus(element, value, healthy) {
    if (!element) return;
    element.textContent = value;
    element.classList.toggle('ok', healthy === true);
    element.classList.toggle('bad', healthy === false);
  }

  function setHint(element, value, state) {
    if (!element) return;
    element.textContent = value;
    element.classList.remove('ok', 'bad');
    if (state) element.classList.add(state);
  }

  function formatClipboardTime(value) {
    return new Date(value).toLocaleTimeString();
  }

  function performPageFind(action) {
    var query = elements.pageFindInput.value.trim();
    request({ type: 'pageFind', data: { action: action, query: query } })
      .then(function (response) {
        setHint(
          elements.pageFindStatus,
          response.total ? '第 ' + response.current + ' / ' + response.total + ' 个匹配' : '没有找到 "' + query + '"',
          response.total ? 'ok' : 'bad'
        );
      })
      .catch(function (error) {
        setHint(elements.pageFindStatus, error.message, 'bad');
      });
  }

  function renderClipboardHistory() {
    elements.clipboardHistoryList.textContent = '';
    if (!clipboardHistory.length) {
      var empty = document.createElement('li');
      empty.className = 'clipboard-empty';
      empty.textContent = '暂无远端复制内容';
      elements.clipboardHistoryList.appendChild(empty);
      return;
    }

    clipboardHistory.forEach(function (item, index) {
      var row = document.createElement('li');
      row.className = 'clipboard-item';
      var text = document.createElement('div');
      text.className = 'clipboard-text';
      text.textContent = item.text;
      var meta = document.createElement('div');
      meta.className = 'clipboard-meta';
      meta.textContent = (item.mode === 'cut' ? '剪切' : '复制') + ' · ' + formatClipboardTime(item.capturedAt);
      var actions = document.createElement('div');
      actions.className = 'clipboard-actions';
      var copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.textContent = '复制到本地';
      copyButton.addEventListener('click', function () {
        if (!navigator.clipboard || !navigator.clipboard.writeText) {
          setHint(elements.clipboardStatus, '浏览器不支持 Clipboard API', 'bad');
          return;
        }
        navigator.clipboard.writeText(item.text).then(
          function () {
            setHint(elements.clipboardStatus, '历史第 ' + (index + 1) + ' 条已复制到本地', 'ok');
          },
          function (error) {
            setHint(elements.clipboardStatus, '写入本地失败：' + error.message, 'bad');
          }
        );
      });
      var pasteButton = document.createElement('button');
      pasteButton.type = 'button';
      pasteButton.textContent = '粘贴远端';
      pasteButton.addEventListener('click', function () {
        request({ type: 'paste', data: { text: item.text } }).then(
          function () {
            setHint(elements.clipboardStatus, '历史内容已发送到远端', 'ok');
          },
          function (error) {
            setHint(elements.clipboardStatus, error.message, 'bad');
          }
        );
      });
      actions.append(copyButton, pasteButton);
      row.append(text, meta, actions);
      elements.clipboardHistoryList.appendChild(row);
    });
  }

  function addClipboardHistory(text, mode) {
    var value = String(text || '');
    if (!value) return;
    if (clipboardHistory[0] && clipboardHistory[0].text === value) return;
    clipboardHistory.unshift({ text: value, mode: mode || 'copy', capturedAt: Date.now() });
    clipboardHistory = clipboardHistory.slice(0, 20);
    renderClipboardHistory();
  }

  function setControlsEnabled(enabled) {
    canControl = enabled;
    [
      'backButton',
      'forwardButton',
      'reloadButton',
      'homeButton',
      'findButton',
      'omnibox',
      'goButton',
      'copyRemoteButton',
      'cutRemoteButton',
      'pasteRemoteButton',
      'insertTextButton',
      'replaceTextButton',
      'uploadButton',
      'uploadChooseButton',
      'uploadConfirmButton',
      'uploadCancelButton',
      'remoteSelectControl',
      'remoteColorControl',
      'remoteDialogAccept',
      'remoteDialogDismiss',
      'pageFindInput',
      'pageFindPrevButton',
      'pageFindNextButton',
      'pageFindClearButton',
    ].forEach(function (id) {
      if (elements[id]) elements[id].disabled = !enabled;
    });
    if (elements.disconnectButton) elements.disconnectButton.disabled = !enabled;
    if (elements.reconnectButton) elements.reconnectButton.disabled = enabled || intentionalClose;
    if (elements.connectButton) elements.connectButton.disabled = enabled;
  }

  function normalizeHost(value) {
    var host = String(value || '')
      .trim()
      .replace(/\/+$/, '');
    if (!host) host = window.location.host || 'localhost:3000';
    if (/^wss?:\/\//i.test(host)) return host;
    if (/^https?:\/\//i.test(host)) return host.replace(/^http/i, 'ws');
    return (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + host;
  }

  function websocketUrl(path) {
    var base = normalizeHost(elements.wsHost.value).replace(/\/+$/, '');
    return base + path + '?token=' + encodeURIComponent(elements.token.value);
  }

  function readParameters() {
    var params = new URLSearchParams(window.location.search);
    if (params.get('sessionId')) elements.sessionId.value = params.get('sessionId');
    if (params.get('token')) elements.token.value = params.get('token');
    if (params.get('wsHost')) elements.wsHost.value = params.get('wsHost');
    return params.get('autoConnect') === '1';
  }

  function fieldsValid() {
    if (!elements.sessionId.value.trim()) {
      alertMessage('缺少 sessionId', true);
      elements.sessionId.focus();
      return false;
    }
    if (!elements.token.value.trim()) {
      alertMessage('缺少 token 或 apiKey', true);
      elements.token.focus();
      return false;
    }
    alertMessage('');
    return true;
  }

  function sendPlain(payload) {
    if (!eventsSocket || eventsSocket.readyState !== WebSocket.OPEN) return false;
    eventsSocket.send(JSON.stringify(payload));
    return true;
  }

  function request(payload, timeoutMs) {
    if (!eventsSocket || eventsSocket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('控制通道未连接'));
    }
    var requestId = 'cv-' + String(++requestSequence);
    var message = Object.assign({ requestId: requestId }, payload);
    return new Promise(function (resolve, reject) {
      var timer = window.setTimeout(function () {
        pendingRequests.delete(requestId);
        reject(new Error((payload.type || '命令') + ' 超时'));
      }, timeoutMs || 8000);
      pendingRequests.set(requestId, { requestType: payload.type, resolve: resolve, reject: reject, timer: timer });
      eventsSocket.send(JSON.stringify(message));
    });
  }

  function resolveResponse(message) {
    var requestId = message.requestId;
    var pending = requestId ? pendingRequests.get(String(requestId)) : null;
    if (!pending) return false;
    pendingRequests.delete(String(requestId));
    window.clearTimeout(pending.timer);
    var data = message.data || {};
    if (data.success === false) {
      pending.reject(new Error(data.error || message.requestType + ' 失败'));
    } else {
      pending.resolve(data);
    }
    return true;
  }

  function clearObjectUrls() {
    activeFrameUrls.forEach(function (url) {
      URL.revokeObjectURL(url);
    });
    activeFrameUrls = [];
    if (elements.screen) elements.screen.removeAttribute('src');
  }

  function arrayBufferToBase64(buffer) {
    var bytes = new Uint8Array(buffer);
    var binary = '';
    var blockSize = 0x8000;
    for (var offset = 0; offset < bytes.length; offset += blockSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + blockSize));
    }
    return btoa(binary);
  }

  function describeUploadFiles(files) {
    if (!files || !files.length) return '未选择文件';
    return Array.prototype.map
      .call(files, function (file) {
        return file.name + ' (' + file.size + ' B)';
      })
      .join(', ');
  }

  function resetUploadPanel(message) {
    pendingUploadFiles = null;
    elements.uploadFileName.textContent = '未选择文件';
    elements.uploadConfirmButton.disabled = true;
    elements.uploadStatus.textContent = message || '';
  }

  function setUploadFiles(files, status) {
    pendingUploadFiles = Array.prototype.slice.call(files || []);
    elements.uploadFileName.textContent = describeUploadFiles(pendingUploadFiles);
    elements.uploadConfirmButton.disabled = pendingUploadFiles.length === 0;
    elements.uploadStatus.textContent = status || '';
  }

  async function uploadFileToMachine(file) {
    var totalChunks = Math.max(1, Math.ceil(file.size / (256 * 1024)));
    var started = await request({
      type: 'fileUploadStart',
      data: { filename: file.name, size: file.size, totalChunks: totalChunks },
    });
    var filepath = started.filepath;
    for (var chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      var chunkBuffer = await file.slice(chunkIndex * 256 * 1024, (chunkIndex + 1) * 256 * 1024).arrayBuffer();
      var encodedChunk = arrayBufferToBase64(chunkBuffer);
      await request({
        type: 'fileUploadChunk',
        data: {
          filepath: filepath,
          chunkIndex: chunkIndex,
          chunk: encodedChunk,
          data: encodedChunk,
          isLast: chunkIndex === totalChunks - 1,
        },
      });
    }
    return filepath;
  }

  async function injectUploadedFiles() {
    if (!pendingUploadFiles || !pendingUploadFiles.length) return;
    elements.uploadConfirmButton.disabled = true;
    try {
      var paths = [];
      for (var index = 0; index < pendingUploadFiles.length; index += 1) {
        setHint(elements.uploadStatus, '正在上传 ' + (index + 1) + '/' + pendingUploadFiles.length, '');
        paths.push(await uploadFileToMachine(pendingUploadFiles[index]));
      }

      if (pendingFileChooser) {
        setHint(elements.uploadStatus, '正在注入远端文件输入框', '');
        await request({
          type: 'fileChooserSelect',
          data: {
            filePaths: paths,
            backendNodeId: pendingFileChooser.backendNodeId,
            selector: pendingFileChooser.selector,
          },
        });
        setHint(elements.uploadStatus, '注入成功', 'ok');
      } else {
        for (var pathIndex = 0; pathIndex < paths.length; pathIndex += 1) {
          setHint(elements.uploadStatus, '正在注入 ' + (pathIndex + 1) + '/' + paths.length, '');
          await request({
            type: 'fileInjectInBrowser',
            data: { filepath: paths[pathIndex], selector: 'input[type="file"]' },
          });
        }
        setHint(elements.uploadStatus, '上传并注入成功', 'ok');
      }
      pendingFileChooser = null;
      window.setTimeout(function () {
        elements.uploadPanel.hidden = true;
        resetUploadPanel();
      }, 1200);
    } catch (error) {
      setHint(elements.uploadStatus, error.message, 'bad');
      elements.uploadConfirmButton.disabled = false;
    }
  }

  function showRemoteDialog(data) {
    activeRemoteDialog = data;
    elements.remoteDialogMessage.textContent = data.message || '';
    elements.remoteDialogPrompt.hidden = data.type !== 'prompt';
    elements.remoteDialogPrompt.value = data.defaultValue || '';
    elements.remoteDialogOverlay.hidden = false;
  }

  function respondRemoteDialog(action) {
    if (!activeRemoteDialog) return;
    var dialog = activeRemoteDialog;
    request({
      type: 'dialogRespond',
      data: {
        dialogId: dialog.dialogId,
        action: action,
        promptText: elements.remoteDialogPrompt.value,
      },
    })
      .then(function () {
        activeRemoteDialog = null;
        elements.remoteDialogOverlay.hidden = true;
      })
      .catch(function (error) {
        alertMessage('对话框响应失败：' + error.message, true);
      });
  }

  function showFormControl(data) {
    focusedFormControl = data;
    elements.formControlPanel.hidden = true;
    elements.remoteSelectControl.hidden = true;
    elements.remoteColorControl.hidden = true;
    if (!data.selector) return;
    if (data.tag === 'select' && Array.isArray(data.options)) {
      elements.remoteSelectControl.textContent = '';
      data.options.forEach(function (option) {
        var item = document.createElement('option');
        item.value = option.value;
        item.label = option.label;
        if (option.value === data.value) item.selected = true;
        elements.remoteSelectControl.appendChild(item);
      });
      elements.remoteSelectControl.hidden = false;
      elements.formControlPanel.hidden = false;
      setHint(elements.formControlStatus, '选择后自动同步远端', '');
    } else if (data.tag === 'input' && String(data.type || '').toLowerCase() === 'color') {
      elements.remoteColorControl.value = data.value || '#2563eb';
      elements.remoteColorControl.hidden = false;
      elements.formControlPanel.hidden = false;
      setHint(elements.formControlStatus, '选择颜色后自动同步远端', '');
    } else if (data.tag === 'input' && String(data.type || '').toLowerCase() === 'file') {
      setHint(elements.formControlStatus, '远端文件输入已就绪，可用上传文件', '');
    }
  }

  function disconnect(reason, allowReconnect) {
    intentionalClose = true;
    if (statsTimer) {
      window.clearInterval(statsTimer);
      statsTimer = null;
    }
    pendingRequests.forEach(function (pending) {
      window.clearTimeout(pending.timer);
      pending.reject(new Error(reason || '连接已关闭'));
    });
    pendingRequests.clear();
    pendingFileChooser = null;
    pendingUploadFiles = null;
    activeRemoteDialog = null;
    focusedFormControl = null;
    elements.uploadPanel.hidden = true;
    elements.formControlPanel.hidden = true;
    elements.remoteDialogOverlay.hidden = true;
    resetUploadPanel();
    if (clipboardCapture) {
      window.clearTimeout(clipboardCapture.timer);
      clipboardCapture = null;
    }
    if (streamSocket) streamSocket.close(1000, 'client disconnect');
    if (eventsSocket) eventsSocket.close(1000, 'client disconnect');
    streamSocket = null;
    eventsSocket = null;
    clearObjectUrls();
    elements.screen.hidden = true;
    elements.emptyState.classList.add('visible');
    latestTabs = [];
    activeTabId = null;
    renderTabs();
    setControlsEnabled(false);
    elements.reconnectButton.disabled = allowReconnect === false;
    setStatus(elements.streamStatus, 'Stream: ' + (reason || '未连接'), false);
    setStatus(elements.eventsStatus, 'Events: ' + (reason || '未连接'), false);
    setStatus(elements.fpsStatus, 'FPS 0', false);
    setStatus(elements.throughputStatus, '0 KB/s', false);
    elements.frameStatus.textContent = '画面 -';
    if (reason) alertMessage(reason, true);
  }

  function sendStreamStats() {
    if (!streamSocket || streamSocket.readyState !== WebSocket.OPEN) return;
    var elapsedMs = Math.max(1, performance.now() - statsWindow.startedAt);
    var stats = {
      fps: Math.max(0, Math.round((statsWindow.frames * 1000) / elapsedMs)),
      kbps: Math.max(0, Math.round(statsWindow.bytes / 1024)),
      renderMs: 0,
      bufferedBytes: streamSocket.bufferedAmount || 0,
    };
    streamSocket.send(JSON.stringify({ type: 'streamStats', stats: stats }));
    setStatus(elements.fpsStatus, 'FPS ' + stats.fps, stats.fps > 0);
    setStatus(elements.throughputStatus, stats.kbps + ' KB/s', stats.kbps >= 0);
    statsWindow.startedAt = performance.now();
    statsWindow.frames = 0;
    statsWindow.bytes = 0;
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
    var blob = new Blob([data], { type: detectImageMime(data) });
    var frameUrl = URL.createObjectURL(blob);
    var previousUrls = activeFrameUrls.slice();
    activeFrameUrls.push(frameUrl);
    elements.screen.onload = function () {
      var currentIndex = activeFrameUrls.indexOf(frameUrl);
      if (currentIndex >= 0) {
        activeFrameUrls.slice(0, currentIndex).forEach(function (url) {
          URL.revokeObjectURL(url);
        });
        activeFrameUrls = activeFrameUrls.slice(currentIndex);
      }
      elements.frameStatus.textContent = '画面 ' + elements.screen.naturalWidth + '×' + elements.screen.naturalHeight;
    };
    elements.screen.src = frameUrl;
    elements.screen.hidden = false;
    elements.emptyState.classList.remove('visible');
    statsWindow.frames += 1;
    statsWindow.bytes += data.byteLength || 0;
  }

  function tabIdOf(tab) {
    return tab.id || tab.tabId || tab.url;
  }

  function tabTitle(tab) {
    var value = tab.title || tab.url || tabIdOf(tab) || 'New tab';
    if (value.length > 38) return value.slice(0, 37) + '…';
    return value;
  }

  function svgIcon(name) {
    var namespace = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(namespace, 'path');
    if (name === 'close') path.setAttribute('d', 'M6 6l12 12M18 6L6 18');
    else path.setAttribute('d', 'M12 5v14M5 12h14');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    svg.appendChild(path);
    return svg;
  }

  function renderTabs() {
    elements.tabStrip.textContent = '';
    latestTabs.forEach(function (tab) {
      var id = tabIdOf(tab);
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'chrome-tab' + (tab.active ? ' active' : '');
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', tab.active ? 'true' : 'false');
      item.title = (tab.title || '') + '\n' + (tab.url || '');
      var icon = document.createElement('span');
      icon.className = 'tab-icon';
      var title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tabTitle(tab);
      var close = document.createElement('span');
      close.className = 'tab-close';
      close.setAttribute('role', 'button');
      close.setAttribute('tabindex', '-1');
      close.setAttribute('aria-label', '关闭 ' + tabTitle(tab));
      close.appendChild(svgIcon('close'));
      close.addEventListener('click', function (event) {
        event.stopPropagation();
        closeTab(id);
      });
      item.append(icon, title, close);
      item.addEventListener('click', function () {
        request({ type: 'tab', action: 'switch', tabId: id }).then(
          function () {
            alertMessage('标签页已切换', false);
          },
          function (error) {
            alertMessage(error.message, true);
          }
        );
      });
      elements.tabStrip.appendChild(item);
    });
    var create = document.createElement('button');
    create.type = 'button';
    create.className = 'new-tab';
    create.setAttribute('aria-label', '新建标签页');
    create.appendChild(svgIcon('create'));
    create.addEventListener('click', function () {
      request({ type: 'tab', action: 'create' }).then(
        function () {
          alertMessage('已新建标签页', false);
        },
        function (error) {
          alertMessage(error.message, true);
        }
      );
    });
    elements.tabStrip.appendChild(create);
  }

  function syncActiveTab() {
    var active = latestTabs.find(function (tab) {
      return tab.active || tabIdOf(tab) === activeTabId;
    });
    var url = (active && active.url) || remoteUrl;
    if (url) setRemoteUrl(url);
  }

  function setRemoteUrl(url) {
    remoteUrl = url;
    elements.omnibox.value = url;
    elements.urlStatus.textContent = url;
    elements.urlStatus.title = url;
  }

  function handleEventsMessage(raw) {
    var message;
    try {
      message = JSON.parse(String(raw));
    } catch (error) {
      alertMessage('控制通道收到无效消息', true);
      return;
    }
    if (message.type === 'response' && resolveResponse(message)) return;
    switch (message.type) {
      case 'configSync':
        alertMessage('远端配置已同步', false);
        break;
      case 'tabList':
        latestTabs = Array.isArray(message.tabs) ? message.tabs : [];
        var active = latestTabs.find(function (tab) {
          return tab.active;
        });
        activeTabId = active ? tabIdOf(active) : activeTabId;
        renderTabs();
        syncActiveTab();
        break;
      case 'navigationChanged':
        setRemoteUrl((message.event && message.event.url) || message.url || remoteUrl);
        break;
      case 'filechooser': {
        var chooserData = message.event || message.data || {};
        pendingFileChooser = {
          backendNodeId: chooserData.backendNodeId,
          multiple: chooserData.multiple !== false,
          selector: 'input[type="file"]',
        };
        elements.uploadPanel.hidden = false;
        setUploadFiles(null, '远端正在等待文件，请选择本地文件');
        break;
      }
      case 'form.field': {
        var fieldData = message.event || message.data || {};
        showFormControl(fieldData);
        break;
      }
      case 'remoteDialog': {
        var dialogData = message.event || message.data || {};
        showRemoteDialog(dialogData);
        break;
      }
      case 'clipboard': {
        var text = (message.event && message.event.text) || message.text || '';
        addClipboardHistory(text, clipboardCapture ? clipboardCapture.mode : 'copy');
        if (clipboardCapture) {
          var capture = clipboardCapture;
          window.clearTimeout(capture.timer);
          clipboardCapture = null;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(
              function () {
                setHint(elements.clipboardStatus, capture.mode === 'cut' ? '剪切到本地成功' : '复制到本地成功', 'ok');
              },
              function (error) {
                setHint(elements.clipboardStatus, '写入本地剪贴板失败：' + error.message, 'bad');
              }
            );
          } else {
            setHint(elements.clipboardStatus, '浏览器不支持 Clipboard API', 'bad');
          }
        } else {
          setHint(elements.clipboardStatus, text ? '远端剪贴板：' + text : '远端剪贴板为空', '');
        }
        break;
      }
      case 'streamAdapted':
        alertMessage('画面质量已自动调整', false);
        break;
      case 'sessionEnded':
        disconnect('会话已结束：' + ((message.data && message.data.reason) || 'unknown'), false);
        break;
      default:
        break;
    }
  }

  function connectStream(generation) {
    setStatus(elements.streamStatus, 'Stream: 连接中', true);
    streamSocket = new WebSocket(
      websocketUrl('/ws/' + encodeURIComponent(elements.sessionId.value.trim()) + '/stream')
    );
    streamSocket.binaryType = 'arraybuffer';
    streamSocket.onopen = function () {
      if (generation !== connectionGeneration) return;
      setStatus(elements.streamStatus, 'Stream: 已连接', true);
      statsWindow = { startedAt: performance.now(), frames: 0, bytes: 0 };
      if (statsTimer) window.clearInterval(statsTimer);
      statsTimer = window.setInterval(sendStreamStats, 2000);
    };
    streamSocket.onmessage = function (event) {
      if (generation !== connectionGeneration) return;
      if (event.data instanceof ArrayBuffer) {
        renderBinaryFrame(event.data);
        return;
      }
      try {
        var message = JSON.parse(String(event.data));
        if (message.type === 'sessionEnded') handleEventsMessage(event.data);
        if (message.type === 'streamAdapted') alertMessage('画面质量已自动调整', false);
      } catch (error) {
        return;
      }
    };
    streamSocket.onerror = function () {
      if (generation !== connectionGeneration) return;
      setStatus(elements.streamStatus, 'Stream: 连接错误', false);
    };
    streamSocket.onclose = function (event) {
      if (generation !== connectionGeneration) return;
      const unexpected = !intentionalClose;
      setStatus(elements.streamStatus, 'Stream: 已关闭 ' + event.code, false);
      if (unexpected) {
        disconnect('连接断开，可以使用重连', true);
      }
      if (unexpected) {
        setStatus(elements.streamStatus, 'Stream: 已关闭 ' + event.code, false);
      }
    };
  }

  function connectEvents(generation) {
    setStatus(elements.eventsStatus, 'Events: 连接中', true);
    eventsSocket = new WebSocket(
      websocketUrl('/ws/' + encodeURIComponent(elements.sessionId.value.trim()) + '/events')
    );
    eventsSocket.onopen = function () {
      if (generation !== connectionGeneration) return;
      setStatus(elements.eventsStatus, 'Events: 已连接', true);
    };
    eventsSocket.onmessage = function (event) {
      if (generation !== connectionGeneration) return;
      handleEventsMessage(event.data);
    };
    eventsSocket.onerror = function () {
      if (generation !== connectionGeneration) return;
      setStatus(elements.eventsStatus, 'Events: 连接错误', false);
    };
    eventsSocket.onclose = function (event) {
      if (generation !== connectionGeneration) return;
      const unexpected = !intentionalClose;
      setStatus(elements.eventsStatus, 'Events: 已关闭 ' + event.code, false);
      if (unexpected) {
        disconnect('连接断开，可以使用重连', true);
      }
      if (unexpected) {
        setStatus(elements.eventsStatus, 'Events: 已关闭 ' + event.code, false);
      }
    };
  }

  function connect() {
    if (!fieldsValid()) return;
    if (streamSocket || eventsSocket) disconnect('准备重新连接', false);
    intentionalClose = false;
    var generation = ++connectionGeneration;
    setControlsEnabled(true);
    connectStream(generation);
    connectEvents(generation);
  }

  function normalizedTarget(value) {
    var target = String(value || '').trim();
    if (!target) return '';
    if (/^(https?|about|data|file):/i.test(target)) return target;
    if (/\s/.test(target)) return 'https://www.google.com/search?q=' + encodeURIComponent(target);
    if (!target.includes('.') || target.includes(' ')) {
      return 'https://www.google.com/search?q=' + encodeURIComponent(target);
    }
    return 'https://' + target;
  }

  function navigate(value) {
    var url = normalizedTarget(value);
    if (!url) return;
    request({ type: 'navigate', data: { url: url } }).then(
      function () {
        setRemoteUrl(url);
        alertMessage('导航已发送', false);
        elements.viewport.focus({ preventScroll: true });
      },
      function (error) {
        alertMessage(error.message, true);
      }
    );
  }

  function keyPress(key, modifiers) {
    var payload = Object.assign({ key: key }, modifiers || {});
    return request({ type: 'event', event: { type: 'keyPress', data: payload } });
  }

  function sendKeyEdge(type, event) {
    var payload = {
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
    };
    return request({ type: type, data: payload });
  }

  function keyComboText(event) {
    var parts = [];
    if (event.ctrlKey) parts.push('Control');
    if (event.shiftKey) parts.push('Shift');
    if (event.altKey) parts.push('Alt');
    if (event.metaKey) parts.push('Meta');
    parts.push(event.key);
    return parts.join('+');
  }

  function sendInputText(value) {
    return request({ type: 'event', event: { type: 'input', data: { value: value } } });
  }

  function beginClipboardCapture(mode) {
    if (clipboardCapture) window.clearTimeout(clipboardCapture.timer);
    var capture = {
      mode: mode,
      timer: window.setTimeout(function () {
        if (clipboardCapture === capture) {
          clipboardCapture = null;
          setHint(elements.clipboardStatus, '远端没有返回剪贴板内容', 'bad');
        }
      }, 2500),
    };
    clipboardCapture = capture;
    setHint(elements.clipboardStatus, mode === 'cut' ? '等待远端剪切…' : '等待远端复制…', '');
  }

  function remoteCopy(mode) {
    beginClipboardCapture(mode);
    request({ type: 'remoteClipboard', data: { mode: mode } }).then(
      function (result) {
        if (result && result.text) addClipboardHistory(result.text, mode);
        setHint(elements.clipboardStatus, mode === 'cut' ? '已发送 Ctrl+X' : '已发送 Ctrl+C', '');
      },
      function (error) {
        if (clipboardCapture) {
          window.clearTimeout(clipboardCapture.timer);
          clipboardCapture = null;
        }
        setHint(elements.clipboardStatus, error.message, 'bad');
      }
    );
  }

  function localPasteToRemote() {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      setHint(elements.clipboardStatus, '浏览器不支持读取剪贴板', 'bad');
      return;
    }
    navigator.clipboard.readText().then(
      function (text) {
        if (!text) {
          setHint(elements.clipboardStatus, '本地剪贴板为空', 'bad');
          return;
        }
        request({ type: 'paste', data: { text: text } }).then(
          function (result) {
            setHint(elements.clipboardStatus, '粘贴成功，远端长度 ' + (result.lengthAfter || text.length), 'ok');
          },
          function (error) {
            setHint(elements.clipboardStatus, error.message, 'bad');
          }
        );
      },
      function (error) {
        setHint(elements.clipboardStatus, '读取剪贴板失败：' + error.message, 'bad');
      }
    );
  }

  function sendVisibleInput(replace) {
    var text = elements.visibleInput.value;
    var action;
    if (!replace) {
      if (!text) {
        setHint(elements.inputStatus, '请先输入要插入的文本', 'bad');
        return;
      }
      action = sendInputText(text);
    } else {
      action = keyPress('a', { ctrlKey: true }).then(function () {
        if (!text) return keyPress('Delete');
        return sendInputText(text);
      });
    }
    action.then(
      function () {
        setHint(elements.inputStatus, replace ? (text ? '替换已发送' : '清空已发送') : '插入已发送', 'ok');
        elements.visibleInput.value = '';
      },
      function (error) {
        setHint(elements.inputStatus, error.message, 'bad');
      }
    );
  }

  function setZoom(value) {
    zoomPercent = Math.min(200, Math.max(50, Math.round(value)));
    elements.screen.style.zoom = String(zoomPercent / 100);
    elements.zoomResetButton.textContent = zoomPercent + '%';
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
    return sendPlain(Object.assign({ type: type, x: point.x, y: point.y }, extra || {}));
  }

  function specialKeyNames() {
    return ['Enter', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape', 'Tab', 'F5'];
  }

  function bindScreenInput() {
    elements.screen.addEventListener('pointermove', function (event) {
      var now = performance.now();
      if (now - lastMouseMoveAt < 24) return;
      lastMouseMoveAt = now;
      sendMappedEvent('mousemove', event.clientX, event.clientY);
    });
    elements.screen.addEventListener('pointerdown', function (event) {
      if (!canControl) return;
      event.preventDefault();
      if (remotePointerDown) {
        sendMappedEvent('mousemove', event.clientX, event.clientY);
        return;
      }
      if (elements.screen.setPointerCapture) {
        try {
          elements.screen.setPointerCapture(event.pointerId);
        } catch (error) {
          return;
        }
      }
      elements.inputBridge.value = '';
      elements.inputBridge.focus({ preventScroll: true });
      sendMappedEvent('mousedown', event.clientX, event.clientY, { clickCount: 1 });
      remotePointerDown = true;
    });
    elements.screen.addEventListener('pointerup', function (event) {
      if (!remotePointerDown) return;
      sendMappedEvent('mouseup', event.clientX, event.clientY, { clickCount: 1 });
      remotePointerDown = false;
    });
    elements.viewport.addEventListener(
      'wheel',
      function (event) {
        if (!canControl) return;
        if (event.ctrlKey) {
          event.preventDefault();
          setZoom(zoomPercent - Math.sign(event.deltaY) * 10);
          return;
        }
        event.preventDefault();
        sendPlain({
          type: 'wheel',
          deltaX: event.deltaMode === 1 ? event.deltaX * 16 : event.deltaX,
          deltaY: event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY,
        });
      },
      { passive: false }
    );
    elements.inputBridge.addEventListener('compositionstart', function () {
      elements.inputBridge.dataset.composing = 'true';
    });
    elements.inputBridge.addEventListener('compositionend', function (event) {
      delete elements.inputBridge.dataset.composing;
      var text = event.data || '';
      elements.inputBridge.value = '';
      if (!text) return;
      sendInputText(text).then(
        function () {
          setHint(elements.inputStatus, '中文输入已发送', 'ok');
        },
        function (error) {
          setHint(elements.inputStatus, error.message, 'bad');
        }
      );
    });
    elements.inputBridge.addEventListener('beforeinput', function (event) {
      if (elements.inputBridge.dataset.composing === 'true') return;
      if (event.inputType === 'insertText' && event.data) {
        event.preventDefault();
        sendInputText(event.data).then(
          function () {
            setHint(elements.inputStatus, '输入已发送', 'ok');
          },
          function (error) {
            setHint(elements.inputStatus, error.message, 'bad');
          }
        );
      }
    });
    elements.inputBridge.addEventListener('input', function () {
      if (elements.inputBridge.dataset.composing === 'true') return;
      elements.inputBridge.value = '';
    });
    elements.inputBridge.addEventListener('keydown', function (event) {
      if (event.key === 'Dead' || event.key === 'Unidentified') return;
      if (event.ctrlKey) {
        if (event.key === 'c' || event.key === 'C') {
          event.preventDefault();
          beginClipboardCapture('copy');
          keyPress('c', { ctrlKey: true });
        } else if (event.key === 'x' || event.key === 'X') {
          event.preventDefault();
          beginClipboardCapture('cut');
          keyPress('x', { ctrlKey: true });
        } else if (event.key === 'v' || event.key === 'V') {
          event.preventDefault();
          localPasteToRemote();
        } else if (event.key === 'a' || event.key === 'A') {
          event.preventDefault();
          keyPress('a', { ctrlKey: true });
        } else if (event.key === 'F5' || event.key === 'F') {
          event.preventDefault();
          keyPress('F5');
        } else if (event.key.length === 1) {
          event.preventDefault();
          activeRawKeys.add(event.code);
          sendKeyEdge('keydown', event).then(
            function () {
              setHint(elements.inputStatus, keyComboText(event) + ' keydown 已发送', 'ok');
            },
            function (error) {
              setHint(elements.inputStatus, error.message, 'bad');
            }
          );
        }
        return;
      }
      var isPrintable = event.key.length === 1;
      var isWasd = isPrintable && /[wasd]/i.test(event.key);
      var hasModifier = event.ctrlKey || event.shiftKey || event.altKey || event.metaKey;
      if (isWasd || (isPrintable && hasModifier)) {
        event.preventDefault();
        activeRawKeys.add(event.code);
        sendKeyEdge('keydown', event).then(
          function () {
            setHint(elements.inputStatus, keyComboText(event) + ' keydown 已发送', 'ok');
          },
          function (error) {
            setHint(elements.inputStatus, error.message, 'bad');
          }
        );
        return;
      }
      if (specialKeyNames().indexOf(event.key) === -1) return;
      event.preventDefault();
      keyPress(event.key).then(
        function () {
          setHint(elements.inputStatus, event.key + ' 已发送', 'ok');
        },
        function (error) {
          setHint(elements.inputStatus, error.message, 'bad');
        }
      );
    });
    elements.inputBridge.addEventListener('keyup', function (event) {
      if (activeRawKeys.has(event.code)) {
        activeRawKeys.delete(event.code);
        event.preventDefault();
        sendKeyEdge('keyup', event).then(
          function () {
            setHint(elements.inputStatus, event.key + ' keyup 已发送', 'ok');
          },
          function (error) {
            setHint(elements.inputStatus, error.message, 'bad');
          }
        );
      }
    });
  }

  function closeTab(id) {
    request({ type: 'tab', action: 'close', tabId: id }).then(
      function () {
        alertMessage('标签页已关闭', false);
      },
      function (error) {
        alertMessage(error.message, true);
      }
    );
  }

  function bindControls() {
    elements.connectionForm.addEventListener('submit', function (event) {
      event.preventDefault();
      connect();
    });
    elements.reconnectButton.addEventListener('click', connect);
    elements.disconnectButton.addEventListener('click', function () {
      disconnect('手动断开', false);
      alertMessage('');
    });
    elements.omniboxForm.addEventListener('submit', function (event) {
      event.preventDefault();
      navigate(elements.omnibox.value);
    });
    elements.backButton.addEventListener('click', function () {
      request({ type: 'goBack' }).catch(function (error) {
        alertMessage(error.message, true);
      });
    });
    elements.forwardButton.addEventListener('click', function () {
      request({ type: 'goForward' }).catch(function (error) {
        alertMessage(error.message, true);
      });
    });
    elements.reloadButton.addEventListener('click', function () {
      request({ type: 'reload' }).catch(function (error) {
        alertMessage(error.message, true);
      });
    });
    elements.homeButton.addEventListener('click', function () {
      navigate(HOME_URL);
    });
    elements.findButton.addEventListener('click', function () {
      elements.pageFindPanel.hidden = !elements.pageFindPanel.hidden;
      if (!elements.pageFindPanel.hidden) elements.pageFindInput.focus();
    });
    elements.pageFindInput.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      performPageFind(event.shiftKey ? 'prev' : 'next');
    });
    elements.pageFindNextButton.addEventListener('click', function () {
      performPageFind('next');
    });
    elements.pageFindPrevButton.addEventListener('click', function () {
      performPageFind('prev');
    });
    elements.pageFindClearButton.addEventListener('click', function () {
      performPageFind('clear');
      elements.pageFindInput.value = '';
      setHint(elements.pageFindStatus, '查找已清除', '');
    });
    elements.zoomInButton.addEventListener('click', function () {
      setZoom(zoomPercent + 10);
    });
    elements.zoomOutButton.addEventListener('click', function () {
      setZoom(zoomPercent - 10);
    });
    elements.zoomResetButton.addEventListener('click', function () {
      setZoom(100);
    });
    elements.fullscreenButton.addEventListener('click', function () {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (elements.viewport.requestFullscreen) elements.viewport.requestFullscreen();
    });
    elements.copyRemoteButton.addEventListener('click', function () {
      remoteCopy('copy');
    });
    elements.cutRemoteButton.addEventListener('click', function () {
      remoteCopy('cut');
    });
    elements.pasteRemoteButton.addEventListener('click', localPasteToRemote);
    elements.insertTextButton.addEventListener('click', function () {
      sendVisibleInput(false);
    });
    elements.replaceTextButton.addEventListener('click', function () {
      sendVisibleInput(true);
    });
    elements.clipboardHistoryButton.addEventListener('click', function () {
      elements.clipboardHistoryPanel.hidden = !elements.clipboardHistoryPanel.hidden;
    });
    elements.clipboardClearButton.addEventListener('click', function () {
      clipboardHistory = [];
      renderClipboardHistory();
    });
    elements.uploadButton.addEventListener('click', function () {
      pendingFileChooser = null;
      elements.uploadPanel.hidden = false;
      setUploadFiles(null, '');
      elements.uploadFileInput.click();
    });
    elements.uploadChooseButton.addEventListener('click', function () {
      elements.uploadFileInput.click();
    });
    elements.uploadFileInput.addEventListener('change', function () {
      setUploadFiles(this.files, '');
    });
    elements.uploadConfirmButton.addEventListener('click', function () {
      void injectUploadedFiles();
    });
    elements.uploadCancelButton.addEventListener('click', function () {
      pendingFileChooser = null;
      elements.uploadPanel.hidden = true;
      resetUploadPanel();
    });
    elements.remoteSelectControl.addEventListener('change', function () {
      if (!focusedFormControl) return;
      request({ type: 'setFormControl', data: { selector: focusedFormControl.selector, value: this.value } })
        .then(function () {
          setHint(elements.formControlStatus, '远端下拉框已更新', 'ok');
        })
        .catch(function (error) {
          setHint(elements.formControlStatus, error.message, 'bad');
        });
    });
    elements.remoteColorControl.addEventListener('input', function () {
      if (!focusedFormControl) return;
      request({ type: 'setFormControl', data: { selector: focusedFormControl.selector, value: this.value } })
        .then(function () {
          setHint(elements.formControlStatus, '远端颜色已更新', 'ok');
        })
        .catch(function (error) {
          setHint(elements.formControlStatus, error.message, 'bad');
        });
    });
    elements.remoteDialogAccept.addEventListener('click', function () {
      respondRemoteDialog('accept');
    });
    elements.remoteDialogDismiss.addEventListener('click', function () {
      respondRemoteDialog('dismiss');
    });
    bindScreenInput();
  }

  function init() {
    var autoConnect = readParameters();
    setControlsEnabled(false);
    elements.reconnectButton.disabled = true;
    setZoom(100);
    renderClipboardHistory();
    bindControls();
    if (autoConnect && fieldsValid()) connect();
  }

  init();
})();
