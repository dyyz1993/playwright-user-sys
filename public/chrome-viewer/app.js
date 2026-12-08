(function () {
  'use strict';

  var HOME_URL = window.location.origin + '/public/remote-interaction-target.html';
  var defaultTestPageRequested = false;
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
    'savePdfButton',
    'downloadButton',
    'downloadPanel',
    'downloadRefreshButton',
    'downloadList',
    'downloadStatus',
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
  // 地址栏带了 autoConnect=1：进页面自动连接；token 也留空时先同源确认登录态再连
  var autoConnectRequested = false;
  // 本轮连接里有没有任一 WebSocket 打开过：区分「握手被拒（1006）」和「连上后断开」
  var connectedOnce = false;
  // 最近一次连接没带 token（走同源登录 Cookie）：握手被拒时的提示与带 token 的旧用法不同
  var lastConnectUsedCookie = false;
  var loginCheckSequence = 0;
  var canControl = false;
  var latestTabs = [];
  var activeTabId = null;
  var remoteUrl = '';
  var zoomPercent = 100;
  var lastMouseMoveAt = 0;
  var pendingMouseMove = null;
  var mouseMoveFlushTimer = 0;
  var remotePointerDown = false;
  var activePointerButton = null;
  var activeLocalModifierKeys = new Set();
  var lastPointerClickAt = 0;
  var lastPointerClickX = 0;
  var lastPointerClickY = 0;
  var lastPointerClickCount = 0;
  var closingTabIds = new Set();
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
  // 最近一帧解码完的画面尺寸。换帧的瞬间 #screen 的 src 已经指向新地址、新画面还没解码完，
  // naturalWidth / naturalHeight 会短暂读到 0，坐标换算拿它顶上
  var lastFrameSize = { width: 0, height: 0 };
  var remoteDownloads = [];
  var autoSavedDownloadIds = new Set();
  var savingDownloadId = null;
  var statsWindow = { startedAt: performance.now(), frames: 0, bytes: 0, renderMsTotal: 0, renders: 0 };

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
      'savePdfButton',
      'downloadButton',
      'downloadRefreshButton',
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
    // token 留空 = 走同源登录 Cookie（服务端先读 query 里的 token，再回退到 Cookie），
    // 此时地址里不带 token 参数；用 URLSearchParams 拼接保证转义正确
    var query = new URLSearchParams();
    var token = elements.token.value.trim();
    if (token) query.set('token', token);
    var queryString = query.toString();
    return base + path + (queryString ? '?' + queryString : '');
  }

  function readParameters() {
    var params = new URLSearchParams(window.location.search);
    if (params.get('sessionId')) elements.sessionId.value = params.get('sessionId');
    if (params.get('token')) elements.token.value = params.get('token');
    if (params.get('wsHost')) elements.wsHost.value = params.get('wsHost');
    autoConnectRequested = params.get('autoConnect') === '1';
    return autoConnectRequested;
  }

  function fieldsValid() {
    if (!elements.sessionId.value.trim()) {
      alertMessage('缺少 sessionId', true);
      elements.sessionId.focus();
      return false;
    }
    // token 允许留空：同源请求自动带登录 Cookie，服务端的查看器通道本来就读 Cookie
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
    lastFrameSize = { width: 0, height: 0 };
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

  function formatDownloadSize(size) {
    if (!Number.isFinite(size) || size < 0) return '未知大小';
    if (size < 1024) return size + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
    return (size / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function renderDownloads() {
    elements.downloadList.textContent = '';
    if (!remoteDownloads.length) {
      var empty = document.createElement('li');
      empty.className = 'clipboard-empty';
      empty.textContent = '暂无远端下载';
      elements.downloadList.appendChild(empty);
      return;
    }
    remoteDownloads.forEach(function (download) {
      var row = document.createElement('li');
      row.className = 'clipboard-item download-item';
      row.dataset.downloadId = download.id;
      var name = document.createElement('div');
      name.className = 'clipboard-text';
      name.textContent = download.filename;
      var meta = document.createElement('div');
      meta.className = 'clipboard-meta';
      var stateText = download.state === 'completed' ? '已完成' : download.state === 'canceled' ? '已取消' : '下载中';
      meta.textContent = stateText + ' · ' + formatDownloadSize(download.totalBytes || download.receivedBytes);
      var actions = document.createElement('div');
      actions.className = 'clipboard-actions';
      var saveButton = document.createElement('button');
      saveButton.type = 'button';
      saveButton.textContent = '保存到本地';
      saveButton.disabled = download.state !== 'completed' || savingDownloadId === download.id;
      saveButton.addEventListener('click', function () {
        void saveDownloadToRemote(download.id);
      });
      actions.appendChild(saveButton);
      row.append(name, meta, actions);
      elements.downloadList.appendChild(row);
    });
  }

  function autoSaveCompletedDownload(download) {
    if (!download || download.state !== 'completed' || autoSavedDownloadIds.has(download.id)) return;
    autoSavedDownloadIds.add(download.id);
    var previousHint = elements.downloadStatus.textContent;
    void saveDownloadToRemote(download.id).then(function () {
      window.setTimeout(function () {
        if (elements.downloadStatus.textContent === '已保存到本地') {
          setHint(elements.downloadStatus, previousHint || '下载已完成：' + download.filename, '');
        }
      }, 5000);
    });
  }

  function base64ToBytes(value) {
    var binary = atob(value);
    var bytes = new Uint8Array(binary.length);
    for (var index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  async function saveDownloadToRemote(downloadId) {
    savingDownloadId = downloadId;
    renderDownloads();
    setHint(elements.downloadStatus, '正在读取远端文件', '');
    var chunks = [];
    var offset = 0;
    try {
      while (true) {
        var response = await request(
          { type: 'downloadContent', data: { downloadId: downloadId, offset: offset, length: 256 * 1024 } },
          30000
        );
        var chunk = base64ToBytes(response.data || '');
        chunks.push(chunk);
        offset = response.offset + chunk.length;
        setHint(elements.downloadStatus, '已读取 ' + formatDownloadSize(offset), '');
        if (response.isLast) break;
      }
      var download = remoteDownloads.find(function (item) { return item.id === downloadId; });
      var blob = new Blob(chunks, { type: 'application/octet-stream' });
      var link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = download ? download.filename : 'remote-download';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
      setHint(elements.downloadStatus, '已保存到本地', 'ok');
    } catch (error) {
      setHint(elements.downloadStatus, error.message, 'bad');
    } finally {
      savingDownloadId = null;
      renderDownloads();
    }
  }

  async function refreshDownloads(showPanel) {
    if (showPanel) elements.downloadPanel.hidden = false;
    setHint(elements.downloadStatus, '正在刷新下载', '');
    try {
      var response = await request({ type: 'downloadList' });
      remoteDownloads = response.downloads || [];
      renderDownloads();
      setHint(elements.downloadStatus, remoteDownloads.length ? '共 ' + remoteDownloads.length + ' 个下载' : '暂无远端下载', '');
    } catch (error) {
      setHint(elements.downloadStatus, error.message, 'bad');
    }
  }

  async function saveRemotePdf() {
    setHint(elements.downloadStatus, '正在保存远端 PDF', '');
    try {
      await request({ type: 'savePdf' }, 30000);
      elements.downloadPanel.hidden = false;
      await refreshDownloads(false);
      setHint(elements.downloadStatus, 'PDF 已保存到下载列表', 'ok');
    } catch (error) {
      setHint(elements.downloadStatus, error.message, 'bad');
    }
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
    remoteDownloads = [];
    elements.uploadPanel.hidden = true;
    elements.formControlPanel.hidden = true;
    elements.downloadPanel.hidden = true;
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
    var renderMs = statsWindow.renders > 0 ? statsWindow.renderMsTotal / statsWindow.renders : 0;
    var stats = {
      fps: Math.max(0, Math.round((statsWindow.frames * 1000) / elapsedMs)),
      kbps: Math.max(0, Math.round(statsWindow.bytes / 1024)),
      renderMs: Math.max(0, Math.round(renderMs)),
      bufferedBytes: streamSocket.bufferedAmount || 0,
    };
    streamSocket.send(JSON.stringify({ type: 'streamStats', stats: stats }));
    setStatus(elements.fpsStatus, 'FPS ' + stats.fps, stats.fps > 0);
    setStatus(elements.throughputStatus, stats.kbps + ' KB/s', stats.kbps >= 0);
    statsWindow.startedAt = performance.now();
    statsWindow.frames = 0;
    statsWindow.bytes = 0;
    statsWindow.renderMsTotal = 0;
    statsWindow.renders = 0;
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
    var frameReceivedAt = performance.now();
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
      statsWindow.renderMsTotal += performance.now() - frameReceivedAt;
      statsWindow.renders += 1;
      if (elements.screen.naturalWidth && elements.screen.naturalHeight) {
        lastFrameSize = { width: elements.screen.naturalWidth, height: elements.screen.naturalHeight };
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
    // 用户正在地址栏里输入时不要动输入内容：标签列表同步（后台标签页一变就会推过来）也会走到这里，
    // 原来无条件覆盖 omnibox.value，把敲了一半的网址冲掉。焦点不在地址栏时照常同步。
    if (document.activeElement !== elements.omnibox) elements.omnibox.value = url;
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
        var hasRealPage = latestTabs.some(function (tab) {
          var url = (tab.url || '').replace(/\/$/, '');
          return url && url !== 'about:blank';
        });
        if (active && !defaultTestPageRequested && !hasRealPage && (active.url || '').replace(/\/$/, '') === 'about:blank') {
          defaultTestPageRequested = true;
          navigate(HOME_URL);
        }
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
        elements.uploadFileInput.accept = chooserData.accept || '';
        elements.uploadFileInput.multiple = pendingFileChooser.multiple;
        elements.uploadPanel.hidden = false;
        setUploadFiles(null, '正在打开本地文件选择器…');
        try {
          elements.uploadFileInput.click();
        } catch (openError) {
          setUploadFiles(null, '请点击“选择本地文件”');
        }
        break;
      }
      case 'downloadUpdated': {
        var updatedDownload = (message.event && message.event.download) || message.download;
        if (!updatedDownload || !updatedDownload.id) break;
        var downloadIndex = remoteDownloads.findIndex(function (item) { return item.id === updatedDownload.id; });
        if (downloadIndex >= 0) remoteDownloads[downloadIndex] = updatedDownload;
        else remoteDownloads.unshift(updatedDownload);
        renderDownloads();
        autoSaveCompletedDownload(updatedDownload);
        if (!elements.downloadPanel.hidden) {
          setHint(
            elements.downloadStatus,
            updatedDownload.state === 'completed' ? '下载已完成：' + updatedDownload.filename : '下载更新：' + updatedDownload.filename,
            updatedDownload.state === 'canceled' ? 'bad' : ''
          );
        }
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
        receiveRemoteClipboard(text, 'copy');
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
      connectedOnce = true;
      setStatus(elements.streamStatus, 'Stream: 已连接', true);
      statsWindow = { startedAt: performance.now(), frames: 0, bytes: 0, renderMsTotal: 0, renders: 0 };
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
        disconnect(unexpectedCloseMessage(), true);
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
      connectedOnce = true;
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
        disconnect(unexpectedCloseMessage(), true);
      }
      if (unexpected) {
        setStatus(elements.eventsStatus, 'Events: 已关闭 ' + event.code, false);
      }
    };
  }

  function unexpectedCloseMessage() {
    // 连接没打开就被关掉（握手被拒，浏览器只能收到 code 1006，分不清 401 / 403 / 410 / 503）
    // 且这次没带 token（走登录 Cookie）时，只能笼统提示；带 token 的旧用法提示保持不变
    if (!connectedOnce && lastConnectUsedCookie) {
      return '无法连接：登录可能已失效，或者机器不在线';
    }
    return '连接断开，可以使用重连';
  }

  function beginConnection() {
    lastConnectUsedCookie = !elements.token.value.trim();
    connectedOnce = false;
    var generation = ++connectionGeneration;
    intentionalClose = false;
    setControlsEnabled(true);
    connectStream(generation);
    connectEvents(generation);
  }

  function verifyLoginThenConnect() {
    // autoConnect=1 且没带 token：先请求同源的登录态（Cookie 自动带上），401 就不发起 WebSocket、
    // 直接提示重新登录；其余结果照常去连，连不上由 1006 的笼统提示兜底
    var checkId = ++loginCheckSequence;
    fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(
      function (response) {
        if (checkId !== loginCheckSequence) return;
        if (response.status === 401) {
          alertMessage('登录已失效，请重新登录后再打开', true);
          return;
        }
        beginConnection();
      },
      function () {
        if (checkId !== loginCheckSequence) return;
        beginConnection();
      }
    );
  }

  function connect() {
    if (!fieldsValid()) return;
    if (streamSocket || eventsSocket) disconnect('准备重新连接', false);
    if (autoConnectRequested && !elements.token.value.trim()) {
      verifyLoginThenConnect();
      return;
    }
    beginConnection();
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

  function receiveRemoteClipboard(text, requestedMode, force) {
    var mode = clipboardCapture ? clipboardCapture.mode : (requestedMode || 'copy');
    if (force) mode = requestedMode || 'copy';
    addClipboardHistory(text, mode);
    if (clipboardCapture) {
      var capture = clipboardCapture;
      window.clearTimeout(capture.timer);
      clipboardCapture = null;
    } else if (!force) {
      setHint(elements.clipboardStatus, text ? '远端剪贴板：' + text : '远端剪贴板为空', '');
      return;
    }
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      setHint(elements.clipboardStatus, '浏览器不支持 Clipboard API', 'bad');
      return;
    }
    navigator.clipboard.writeText(text).then(
      function () {
        setHint(elements.clipboardStatus, mode === 'cut' ? '剪切到本地成功' : '复制到本地成功', 'ok');
      },
      function (error) {
        setHint(elements.clipboardStatus, '写入本地剪贴板失败：' + error.message, 'bad');
      }
    );
  }

  function remoteCopy(mode) {
    beginClipboardCapture(mode);
    request({ type: 'remoteClipboard', data: { mode: mode } }).then(
      function (result) {
        if (result && result.text) {
          receiveRemoteClipboard(result.text, mode, true);
        } else {
          setHint(elements.clipboardStatus, mode === 'cut' ? '已发送远端剪切' : '已发送远端复制', '');
        }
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
    // 换帧中途尺寸读到 0 时用上一帧的：落在这一瞬间的点击（实测每次换帧后都有 0~12ms 的窗口，
    // 机器忙时更长）原来会因为拿不到画面尺寸被静默丢掉
    var frameWidth = elements.screen.naturalWidth || lastFrameSize.width;
    var frameHeight = elements.screen.naturalHeight || lastFrameSize.height;
    if (!frameWidth || !frameHeight) return null;
    var bounds = elements.screen.getBoundingClientRect();
    var scale = Math.min(bounds.width / frameWidth, bounds.height / frameHeight);
    var renderedWidth = frameWidth * scale;
    var renderedHeight = frameHeight * scale;
    var offsetX = (bounds.width - renderedWidth) / 2;
    var offsetY = (bounds.height - renderedHeight) / 2;
    var x = (clientX - bounds.left - offsetX) / scale;
    var y = (clientY - bounds.top - offsetY) / scale;
    if (x < 0 || y < 0 || x > frameWidth || y > frameHeight) return null;
    return { x: Math.round(x), y: Math.round(y) };
  }

  function sendMappedEvent(type, clientX, clientY, extra) {
    var point = mapRemotePoint(clientX, clientY);
    if (!point) return false;
    return sendPlain(Object.assign({ type: type, x: point.x, y: point.y }, extra || {}));
  }

  function pointerButtonName(event) {
    if (event.button === 1) return 'middle';
    if (event.button === 2) return 'right';
    return 'left';
  }

  function pointerModifiers(event) {
    return {
      ctrlKey: event.ctrlKey === true || activeLocalModifierKeys.has('Control'),
      shiftKey: event.shiftKey === true || activeLocalModifierKeys.has('Shift'),
      altKey: event.altKey === true || activeLocalModifierKeys.has('Alt'),
      metaKey: event.metaKey === true || activeLocalModifierKeys.has('Meta'),
    };
  }

  function nextPointerClickCount(event, button) {
    var now = performance.now();
    var isRepeat =
      button === 'left' &&
      now - lastPointerClickAt < 500 &&
      Math.abs(event.clientX - lastPointerClickX) < 5 &&
      Math.abs(event.clientY - lastPointerClickY) < 5;
    lastPointerClickAt = now;
    lastPointerClickX = event.clientX;
    lastPointerClickY = event.clientY;
    lastPointerClickCount = isRepeat ? Math.min(3, lastPointerClickCount + 1) : 1;
    return lastPointerClickCount;
  }

  function specialKeyNames() {
    return ['Enter', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape', 'Tab', 'F5'];
  }

  function bindScreenInput() {
    var isRemoteShortcutTarget = function (event) {
      return document.activeElement === elements.inputBridge || elements.screen.contains(event.target);
    };
    window.addEventListener('keydown', function (event) {
      if (!canControl || !event.metaKey) return;
      var key = event.key.toLowerCase();
      if (key !== 'c' && key !== 'x' && key !== 'v') return;
      if (!isRemoteShortcutTarget(event)) return;
      event.preventDefault();
      if (key === 'c') remoteCopy('copy');
      else if (key === 'x') remoteCopy('cut');
      else localPasteToRemote();
    }, true);
    var flushPendingMouseMove = function () {
      mouseMoveFlushTimer = 0;
      lastMouseMoveAt = performance.now();
      if (!pendingMouseMove) return;
      var event = pendingMouseMove;
      pendingMouseMove = null;
      sendMappedEvent('mousemove', event.clientX, event.clientY);
    };
    var trackLocalModifier = function (event, pressed) {
      if (event.key === 'Control' || event.key === 'Shift' || event.key === 'Alt' || event.key === 'Meta') {
        if (pressed) activeLocalModifierKeys.add(event.key);
        else activeLocalModifierKeys.delete(event.key);
      }
    };
    window.addEventListener('keydown', function (event) { trackLocalModifier(event, true); });
    window.addEventListener('keyup', function (event) { trackLocalModifier(event, false); });
    window.addEventListener('blur', function () { activeLocalModifierKeys.clear(); });
    var sendMouseMoveThrottled = function (event) {
      var now = performance.now();
      if (now - lastMouseMoveAt < 24) {
        pendingMouseMove = event;
        if (!mouseMoveFlushTimer) {
          mouseMoveFlushTimer = window.setTimeout(flushPendingMouseMove, 24 - (now - lastMouseMoveAt));
        }
        return;
      }
      // 不在节流窗口里：先把之前压着的位置发掉，再把当前位置直接发出去。
      // 原来只调用 flushPendingMouseMove()，而它发的是"上一个被节流的事件"，当前位置不会被发：
      // 鼠标停下来的最后一下（或两次移动间隔超过 24ms 的每一下）到不了远程，悬停、离开都不会触发。
      flushPendingMouseMove();
      lastMouseMoveAt = performance.now();
      sendMappedEvent('mousemove', event.clientX, event.clientY);
    };
    // ---- 手机触摸手势（只作用于 pointerType === 'touch'，鼠标 / 触控笔完全走上面的老路子）----
    // 单指 = 指针（轻点 / 拖动），双指 = 滚动远程页面，长按 = 在按住的位置弹右键。
    // 单指按下不再立刻发 mousedown：按下那一瞬还不知道这是轻点、拖动还是长按。
    //   - 轻点：抬起时补发 mousedown + mouseup（远端完成一次点击）；
    //   - 拖动：移出 8px 斜率时补发 mousedown（位置还是按下的点），之后跟着 mousemove；
    //   - 长按：按住 550ms、位移没出 8px，发 contextMenu，这次触摸的抬起不再当轻点。
    // 这样长按不会先给远端留下一个按着的左键（也就不会在弹右键前先触发一次远端点击）。
    var TOUCH_LONG_PRESS_MS = 550;
    var TOUCH_SLOP_PX = 8;
    var activeTouchPoints = new Map(); // pointerId -> 最近位置
    var touchPress = null; // 进行中的单指手势
    var touchScrolling = false;
    var touchScrollX = 0;
    var touchScrollY = 0;
    var releaseQueuedMouseMove = function () {
      if (mouseMoveFlushTimer) {
        window.clearTimeout(mouseMoveFlushTimer);
        mouseMoveFlushTimer = 0;
      }
      pendingMouseMove = null;
    };
    var touchMidpoint = function () {
      var points = Array.from(activeTouchPoints.values());
      return { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
    };
    var touchRenderScale = function () {
      // 中点位移是画面上的 CSS 像素，滚轮要走远程像素：除以画面缩放，手指和内容 1:1 跟手
      var frameWidth = elements.screen.naturalWidth || lastFrameSize.width;
      var frameHeight = elements.screen.naturalHeight || lastFrameSize.height;
      if (!frameWidth || !frameHeight) return 0;
      var bounds = elements.screen.getBoundingClientRect();
      return Math.min(bounds.width / frameWidth, bounds.height / frameHeight);
    };
    var touchMouseEvent = function (press, type, clientX, clientY) {
      return sendMappedEvent(
        type,
        clientX,
        clientY,
        Object.assign({ button: press.button, clickCount: press.clickCount }, press.modifiers)
      );
    };
    var beginTouchPointer = function (event) {
      if (activeTouchPoints.has(event.pointerId)) return;
      if (elements.screen.setPointerCapture) {
        try {
          elements.screen.setPointerCapture(event.pointerId);
        } catch (error) {
          return;
        }
      }
      activeTouchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activeTouchPoints.size === 2 && !touchScrolling) {
        // 第二根手指落下：单指手势到此为止。如果左键已经发给远端（单指已在拖动），
        // 在最后发出去的位置补一个 mouseup，远端不会留下一个按着的鼠标键。
        if (touchPress && touchPress.longPressTimer) {
          window.clearTimeout(touchPress.longPressTimer);
        }
        releaseQueuedMouseMove();
        if (touchPress && touchPress.sentDown) {
          touchMouseEvent(touchPress, 'mouseup', touchPress.sentX, touchPress.sentY);
        }
        touchPress = null;
        touchScrolling = true;
        var started = touchMidpoint();
        touchScrollX = started.x;
        touchScrollY = started.y;
        return;
      }
      if (activeTouchPoints.size === 1) {
        elements.inputBridge.value = '';
        elements.inputBridge.focus({ preventScroll: true });
        var touchButton = pointerButtonName(event);
        var press = {
          id: event.pointerId,
          clientX: event.clientX,
          clientY: event.clientY,
          button: touchButton,
          clickCount: nextPointerClickCount(event, touchButton),
          modifiers: pointerModifiers(event),
          sentDown: false,
          sentX: event.clientX,
          sentY: event.clientY,
          longPressTimer: 0,
          consumed: false,
        };
        touchPress = press;
        press.longPressTimer = window.setTimeout(function () {
          press.longPressTimer = 0;
          if (!canControl || touchPress !== press || press.sentDown || press.consumed) return;
          if (!activeTouchPoints.has(press.id) || activeTouchPoints.size !== 1) return;
          // 长按成立：在这个位置发右键。左键从没按下去过，远端不会收到多余的点击；
          // 这次触摸随后的移动和抬起都不再参与任何手势。
          press.consumed = true;
          sendMappedEvent('contextMenu', press.clientX, press.clientY);
        }, TOUCH_LONG_PRESS_MS);
      }
      // 第三根及以后的手指（滚动中落下）不参与手势，只记录位置
    };
    var moveTouchPointer = function (event) {
      if (!activeTouchPoints.has(event.pointerId)) return;
      activeTouchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touchScrolling) {
        if (activeTouchPoints.size < 2 || !canControl) return;
        var mid = touchMidpoint();
        var deltaX = mid.x - touchScrollX;
        var deltaY = mid.y - touchScrollY;
        if (!deltaX && !deltaY) return;
        // 手指往上拖 = 想看下面的内容 = 滚轮向下（wheel 的 deltaY 为正）
        var scale = touchRenderScale();
        if (scale) {
          sendMappedEvent('wheel', mid.x, mid.y, {
            deltaX: -deltaX / scale,
            deltaY: -deltaY / scale,
          });
        }
        // 无论发没发出去（中点出了画面就会丢）都重新锚定，回到画面里时不补跳变
        touchScrollX = mid.x;
        touchScrollY = mid.y;
        return;
      }
      var press = touchPress;
      if (!press || press.id !== event.pointerId || press.consumed) return;
      var offsetX = event.clientX - press.clientX;
      var offsetY = event.clientY - press.clientY;
      if (!press.sentDown) {
        if (offsetX * offsetX + offsetY * offsetY <= TOUCH_SLOP_PX * TOUCH_SLOP_PX) return;
        // 出了斜率：这是拖动，补发按下的 mousedown，长按取消
        if (press.longPressTimer) {
          window.clearTimeout(press.longPressTimer);
          press.longPressTimer = 0;
        }
        press.sentDown = true;
        touchMouseEvent(press, 'mousedown', press.clientX, press.clientY);
      }
      sendMouseMoveThrottled(event);
      press.sentX = event.clientX;
      press.sentY = event.clientY;
    };
    var settleTouchAfterFingerChange = function () {
      if (activeTouchPoints.size >= 2) {
        // 还有两根以上：重新锚定中点，剩下的手指接着滚，不补跳变
        var mid = touchMidpoint();
        touchScrollX = mid.x;
        touchScrollY = mid.y;
        return;
      }
      // 少于两根：滚动结束。剩下没抬的那根保持不动（不发 mousemove、不当轻点），
      // 抬起就结束，避免滚完之后手指一歪意外拖动远端。
      touchScrolling = false;
      releaseQueuedMouseMove();
    };
    var endTouchPointer = function (event) {
      if (!activeTouchPoints.has(event.pointerId)) return;
      activeTouchPoints.delete(event.pointerId);
      if (touchScrolling) {
        settleTouchAfterFingerChange();
        return;
      }
      var press = touchPress;
      if (!press || press.id !== event.pointerId) return;
      if (press.longPressTimer) {
        window.clearTimeout(press.longPressTimer);
        press.longPressTimer = 0;
      }
      touchPress = null;
      if (press.consumed) return; // 长按已经把右键发出去：这次抬起不再当轻点
      if (press.sentDown) {
        touchMouseEvent(press, 'mouseup', event.clientX, event.clientY);
        return;
      }
      // 轻点：按下时没发过 mousedown，抬起时在原位补一对，远端完成一次点击
      touchMouseEvent(press, 'mousedown', press.clientX, press.clientY);
      touchMouseEvent(press, 'mouseup', event.clientX, event.clientY);
    };
    var cancelTouchPointer = function (event) {
      if (!activeTouchPoints.has(event.pointerId)) return;
      activeTouchPoints.delete(event.pointerId);
      if (touchScrolling) {
        settleTouchAfterFingerChange();
        return;
      }
      var press = touchPress;
      if (!press || press.id !== event.pointerId) return;
      if (press.longPressTimer) {
        window.clearTimeout(press.longPressTimer);
        press.longPressTimer = 0;
      }
      touchPress = null;
      // 已经发到远端的左键要补 mouseup，别留着；还没按下的轻点直接作废，不发幽灵点击
      if (press.sentDown) {
        touchMouseEvent(press, 'mouseup', press.sentX, press.sentY);
      }
    };
    elements.screen.addEventListener('pointermove', function (event) {
      if (event.pointerType === 'touch') {
        moveTouchPointer(event);
        return;
      }
      sendMouseMoveThrottled(event);
    });
    elements.screen.addEventListener('pointerdown', function (event) {
      if (!canControl) return;
      event.preventDefault();
      if (event.pointerType === 'touch') {
        beginTouchPointer(event);
        return;
      }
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
      var pointerButton = pointerButtonName(event);
      var pointerClickCount = nextPointerClickCount(event, pointerButton);
      activePointerButton = pointerButton;
      remotePointerDown = true;
      if (pointerButton === 'right') return;
      sendMappedEvent(
        'mousedown',
        event.clientX,
        event.clientY,
        Object.assign({ button: pointerButton, clickCount: pointerClickCount }, pointerModifiers(event))
      );
    });
    elements.screen.addEventListener('pointerup', function (event) {
      if (event.pointerType === 'touch') {
        endTouchPointer(event);
        return;
      }
      if (!remotePointerDown) return;
      var releasedButton = activePointerButton || pointerButtonName(event);
      if (releasedButton === 'right') {
        remotePointerDown = false;
        activePointerButton = null;
        return;
      }
      sendMappedEvent(
        'mouseup',
        event.clientX,
        event.clientY,
        Object.assign(
          { button: releasedButton, clickCount: lastPointerClickCount },
          pointerModifiers(event)
        )
      );
      remotePointerDown = false;
      activePointerButton = null;
    });
    elements.screen.addEventListener('pointercancel', function (event) {
      if (event.pointerType !== 'touch') return;
      cancelTouchPointer(event);
    });
    elements.screen.addEventListener('contextmenu', function (event) {
      event.preventDefault();
      if (!canControl) return;
      // 有些触摸环境长按会触发本地 contextmenu：长按手势已经发过右键就不再重复，
      // 还在等的手势则就此取消，右键统一走这一条现成的路径。
      var touchContextAlreadySent = touchPress && !touchPress.sentDown && touchPress.consumed;
      if (touchPress && !touchPress.sentDown && !touchPress.consumed) {
        if (touchPress.longPressTimer) window.clearTimeout(touchPress.longPressTimer);
        touchPress = null;
      }
      if (touchContextAlreadySent) return;
      sendMappedEvent('contextMenu', event.clientX, event.clientY);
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
        sendMappedEvent(
          'wheel',
          event.clientX,
          event.clientY,
          {
            deltaX: event.deltaMode === 1 ? event.deltaX * 16 : event.deltaX,
            deltaY: event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY,
          }
        );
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
    if (!id || closingTabIds.has(id)) return;
    closingTabIds.add(id);
    request({ type: 'tab', action: 'close', tabId: id }).then(
      function () {
        alertMessage('标签页已关闭', false);
        closingTabIds.delete(id);
      },
      function (error) {
        alertMessage(error.message, true);
        closingTabIds.delete(id);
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
      setUploadFiles(this.files, pendingFileChooser ? '已选择文件，正在同步到远端…' : '');
      if (pendingFileChooser) void injectUploadedFiles();
    });
    elements.uploadConfirmButton.addEventListener('click', function () {
      void injectUploadedFiles();
    });
    elements.savePdfButton.addEventListener('click', function () {
      void saveRemotePdf();
    });
    elements.downloadButton.addEventListener('click', function () {
      void refreshDownloads(true);
    });
    elements.downloadRefreshButton.addEventListener('click', function () {
      void refreshDownloads(false);
    });
    elements.viewport.addEventListener('dragover', function (event) {
      if (event.dataTransfer && Array.prototype.indexOf.call(event.dataTransfer.types || [], 'Files') >= 0) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }
    });
    elements.viewport.addEventListener('drop', function (event) {
      if (!event.dataTransfer || !event.dataTransfer.files || !event.dataTransfer.files.length) return;
      event.preventDefault();
      elements.uploadPanel.hidden = false;
      setUploadFiles(event.dataTransfer.files, '已拖入本地文件，正在注入');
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
    // HTML 里 token 输入框带着 required，浏览器会在 submit 事件前拦下空值，「token 可留空」就落不了地；
    // 必填校验交给 fieldsValid（sessionId 仍必填）
    elements.token.required = false;
    setZoom(100);
    renderClipboardHistory();
    bindControls();
    if (autoConnect && fieldsValid()) connect();
  }

  init();
})();
