/**
 * BrowserViewer — 极简版远程浏览器实时查看器 SDK
 *
 * 使用方式：
 *   方式1: 自动挂载
 *     <div id="viewer-container"></div>
 *     <script src="/browser-viewer/browser-viewer.js"></script>
 *     <script>
 *       const viewer = new BrowserViewer({
 *         containerId: 'viewer-container',
 *         sessionId: 'xxx',
 *       });
 *       viewer.connect();
 *     </script>
 *
 *   方式2: iframe 嵌入
 *     <iframe src="/browser-viewer/index.html?sessionId=xxx"
 *             style="width:100%;height:600px;border:none;">
 *     </iframe>
 */
class BrowserViewer {
  constructor(options) {
    this.containerId = options.containerId;
    this.sessionId = options.sessionId;
    this.wsHost = options.wsHost || location.host;
    this.token = options.token || '';
    this.showLocalCursor = options.showLocalCursor !== false;
    this.remoteCursorEnabled = false;
    this.remoteCursorCalibrating = false;
    this.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';

    this.streamWs = null;
    this.eventsWs = null;
    this.container = null;
    this.img = null;
    // 最近一帧解码完的画面尺寸：换帧瞬间 img.naturalWidth/Height 是 0，坐标要靠它兜底
    this._lastDecodedFrame = { width: 0, height: 0 };
    this.connected = false;
    this.frameCount = 0;
    this.lastBlobUrl = null;
    this.fpsFrameCount = 0;
    this.lastFpsTime = Date.now();
    this.currentFps = 0;
    this.bandwidthBytes = 0;
    this.lastBandwidthTime = Date.now();
    this.currentBandwidth = 0;
    this.cursor = document.createElement('div');
    this.cursor.style.cssText = 'position:absolute;width:10px;height:10px;border-radius:50%;background:rgba(255,0,0,0.5);border:2px solid rgba(255,0,0,0.8);pointer-events:none;transform:translate(-50%,-50%);display:none;z-index:9999;';
    this._cursorColor = 'normal';
    this.cursorOffset = /Android|webOS|iPhone|iPad|iPod/i.test(navigator.userAgent) ? 40 : 0;
    this._cursorX = 0;
    this._cursorY = 0;
    this._cursorInitialized = false;
    this._pendingFrameBlob = null;
    this._frameRenderScheduled = false;
    this._lastMouseMove = null;
    this._mouseMoveTimer = null;
    this._touchMode = 'touchpad';
    this._viewerScale = 1;
    this._directPointerDown = false;
    this._frameArrivedAt = 0;
    this._renderSamples = [];
    this._streamStatsTimer = null;
    this._frameCount = 0;
    this._reconnectAttempts = 0;
    this._maxReconnectAttempts = 3;
    this._pendingLocalCopy = false;
    this._pendingLocalCopyIsMobile = false;
    this._lastInputValue = '';
    this._fmCurrentPath = null;
    this._fmMode = 'session';
    this._fmThumbnailCache = {};

    this.loadingIndicator = document.createElement('div');
    this.loadingIndicator.style.cssText = 'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);text-align:center;color:#666;font-size:14px;z-index:10;pointer-events:none;';
    this.loadingIndicator.innerHTML = '<div style="font-size:32px;margin-bottom:8px;">⏳</div><div>正在连接远程浏览器...</div>';

    this.errorIndicator = document.createElement('div');
    this.errorIndicator.style.cssText = 'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);text-align:center;padding:24px;background:white;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,0.15);z-index:20;display:none;width:80%;max-width:320px;';
    this.errorIndicator.innerHTML = '<div style="font-size:40px;margin-bottom:8px;">😵</div><div id="error-text" style="font-size:15px;color:#333;margin-bottom:12px;">连接失败</div><button onclick="location.reload()" style="padding:10px 24px;background:#007AFF;color:white;border:none;border-radius:8px;font-size:14px;cursor:pointer;">重新连接</button>';

    this.hiddenInput = document.createElement('textarea');
    this.hiddenInput.style.cssText = 'position:fixed;top:-100px;left:-100px;width:1px;height:40px;opacity:0.01;font-size:16px;border:none;outline:none;resize:none;';
    this.hiddenInput.setAttribute('autocomplete', 'off');
    this.hiddenInput.setAttribute('autocorrect', 'off');
    this.hiddenInput.setAttribute('autocapitalize', 'off');
    this.hiddenInput.setAttribute('spellcheck', 'false');
    this.hiddenInput.setAttribute('inputmode', 'text');
    document.body.appendChild(this.hiddenInput);

    var self = this;
    var isComposing = false;

    this.hiddenInput.addEventListener('compositionstart', function() {
      isComposing = true;
    });

    this.hiddenInput.addEventListener('compositionend', function(e) {
      isComposing = false;
      var composedText = e.data || '';
      self.hiddenInput.value = '';
      self._lastInputValue = '';
      if (composedText) {
        var inputData = { value: composedText };
        if (self._focusedSelector) {
          inputData.selector = self._focusedSelector;
          if (self._focusedFrameSelector) inputData.frameSelector = self._focusedFrameSelector;
        }
        self.send({ type: 'event', event: { type: 'input', data: inputData } });
      }
    });

    this.hiddenInput.addEventListener('input', function(e) {
      if (isComposing) return;
      var newValue = self.hiddenInput.value;

      if (newValue === '' && self._lastInputValue === '') return;

      if (newValue.length > self._lastInputValue.length) {
        var addedText = newValue.substring(self._lastInputValue.length);
        if (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(addedText)) {
          var inputDataCJK = { value: addedText };
          if (self._focusedSelector) {
            inputDataCJK.selector = self._focusedSelector;
            if (self._focusedFrameSelector) inputDataCJK.frameSelector = self._focusedFrameSelector;
          }
          self.send({ type: 'event', event: { type: 'input', data: inputDataCJK } });
        } else {
          for (var i = 0; i < addedText.length; i++) {
            var ch = addedText[i];
            self.send({ type: 'event', event: { type: 'keydown', data: { key: ch, code: 'Key' + ch.toUpperCase() } } });
            self.send({ type: 'event', event: { type: 'keyup', data: { key: ch, code: 'Key' + ch.toUpperCase() } } });
          }
        }
      } else if (newValue.length < self._lastInputValue.length) {
        var deletedCount = self._lastInputValue.length - newValue.length;
        for (var j = 0; j < deletedCount; j++) {
          self.send({ type: 'event', event: { type: 'keydown', data: { key: 'Backspace', code: 'Backspace' } } });
          self.send({ type: 'event', event: { type: 'keyup', data: { key: 'Backspace', code: 'Backspace' } } });
        }
      }
      self._lastInputValue = newValue;
    });
  }

  mount() {
    this.container = document.getElementById(this.containerId);
    if (!this.container) throw new Error('#' + this.containerId + ' not found');

    this.container.innerHTML =
      '<div id="bv-wrapper" style="width:100%;height:100%;position:relative;background:#000;display:flex;align-items:center;justify-content:center;overflow:hidden;">' +
          '<div id="bv-viewport" style="position:relative;width:100%;height:100%;line-height:0;">' +
            '<img id="bv-screen" alt="远程浏览器画面" crossOrigin="anonymous" draggable="false" style="display:block;width:100%;height:100%;object-fit:contain;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:none;pointer-events:auto;" />' +
          '<div id="bv-cursor-layer" style="position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;"></div>' +
          '<div id="bv-status" style="position:absolute;top:10px;left:10px;color:#fff;font-size:12px;z-index:10;font-family:system-ui,-apple-system,sans-serif;background:rgba(0,0,0,0.5);padding:2px 8px;border-radius:4px;">连接中...</div>' +
        '</div>' +
      '</div>';
    this.img = this.container.querySelector('#bv-screen');
    this._wrapper = this.container.querySelector('#bv-wrapper');
    this._viewport = this.container.querySelector('#bv-viewport');
    this._cursorLayer = this.container.querySelector('#bv-cursor-layer');
    this.img.draggable = false;
    if (this.container) {
      this.container.appendChild(this.loadingIndicator);
      this.container.appendChild(this.errorIndicator);
    }
    this.img.style.userSelect = 'none';
    this.img.style.webkitUserSelect = 'none';
    this.img.style.webkitTouchCallout = 'none';
    this.img.style.touchAction = 'none';
    this.img.style.cursor = this.showLocalCursor ? 'none' : 'auto';
    var imgEl = this.img;
    imgEl.addEventListener('dragstart', function(e) { e.preventDefault(); });
    imgEl.addEventListener('selectstart', function(e) { e.preventDefault(); });
    imgEl.addEventListener('contextmenu', function(e) { e.preventDefault(); });
    // 每来一帧 img.src 就被换掉，换图到解码完之间 naturalWidth/naturalHeight 是 0；
    // 在 load 里记下最近一帧解码完的尺寸，换帧瞬间的点击坐标用它兜底（getRemoteCoords）。
    // 只记非零尺寸：load 时 naturalWidth 必然有值，防的是别处把 getter 弄成 0 后把兜底尺寸也抹掉
    var viewer = this;
    imgEl.addEventListener('load', function() {
      if (imgEl.naturalWidth && imgEl.naturalHeight) {
        viewer._lastDecodedFrame.width = imgEl.naturalWidth;
        viewer._lastDecodedFrame.height = imgEl.naturalHeight;
      }
    });
    // Cursor must be inside viewport so left/top are relative to viewport = img's container
    if (this._cursorLayer) {
      this._cursorLayer.appendChild(this.cursor);
    }

    this.kbBtn = document.createElement('div');
    this.kbBtn.style.cssText = 'position:absolute;bottom:10px;right:10px;width:44px;height:44px;border-radius:22px;background:rgba(0,122,255,0.8);color:white;display:flex;align-items:center;justify-content:center;font-size:20px;cursor:pointer;z-index:9999;user-select:none;';
    this.kbBtn.textContent = '\u2328';
    var self = this;
    this.kbBtn.addEventListener('click', function() {
      if (self.cursorOffset === 0) {
        self._toggleRemoteKeyboard();
      } else {
        // 移动端：如果输入框已显示就隐藏，否则显示
        if (self._inputBar && self._inputBar.style.display !== 'none') {
          self._hideInputBar();
        } else {
          self._showInputBar('');
        }
      }
    });
    if (this.container) {
      this.container.appendChild(this.kbBtn);
    }

    // === 移动端可见输入框（初始隐藏）===
    if (this.cursorOffset > 0) {
      this._inputBar = document.createElement('div');
      this._inputBar.style.cssText = 'position:absolute;bottom:60px;left:10px;right:60px;background:rgba(30,30,30,0.95);border-radius:12px;padding:8px 12px;display:none;z-index:10000;box-shadow:0 -2px 16px rgba(0,0,0,0.4);';

      var inputRow = document.createElement('div');
      inputRow.style.cssText = 'display:flex;align-items:center;gap:8px;';

      var inputLabel = document.createElement('div');
      inputLabel.style.cssText = 'font-size:10px;color:rgba(255,255,255,0.5);white-space:nowrap;max-width:80px;overflow:hidden;text-overflow:ellipsis;';
      inputLabel.textContent = '';

      this._inputField = document.createElement('input');
      this._inputField.type = 'text';
      this._inputField.style.cssText = 'flex:1;background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.2);border-radius:8px;padding:8px 10px;color:white;font-size:15px;outline:none;';
      this._inputField.setAttribute('placeholder', '输入内容...');

      var clearBtn = document.createElement('div');
      clearBtn.style.cssText = 'width:32px;height:32px;border-radius:50%;background:rgba(255,59,48,0.7);color:white;display:flex;align-items:center;justify-content:center;font-size:16px;cursor:pointer;flex-shrink:0;';
      clearBtn.textContent = '✕';
      clearBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        self._inputField.value = '';
        self._syncInputToRemote();
        self._inputField.focus();
      });

      var sendBtn = document.createElement('div');
      sendBtn.style.cssText = 'width:32px;height:32px;border-radius:50%;background:rgba(0,122,255,0.8);color:white;display:flex;align-items:center;justify-content:center;font-size:16px;cursor:pointer;flex-shrink:0;';
      sendBtn.textContent = '↵';
      sendBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        // 发送 Enter 键
        self.send({ type: 'event', event: { type: 'keydown', data: { key: 'Enter', code: 'Enter' } } });
        self.send({ type: 'event', event: { type: 'keyup', data: { key: 'Enter', code: 'Enter' } } });
        self._hideInputBar();
      });

      inputRow.appendChild(inputLabel);
      inputRow.appendChild(this._inputField);
      inputRow.appendChild(clearBtn);
      inputRow.appendChild(sendBtn);
      this._inputBar.appendChild(inputRow);
      this._inputLabel = inputLabel;

      // 点击输入栏外部关闭
      this._inputBar.addEventListener('click', function(e) {
        e.stopPropagation();
      });

      // 输入事件：实时同步到远程
      var inputComposing = false;
      this._inputField.addEventListener('compositionstart', function() {
        inputComposing = true;
      });
      this._inputField.addEventListener('compositionend', function(ce) {
        inputComposing = false;
        self._syncInputToRemote();
      });
      this._inputField.addEventListener('input', function() {
        if (!inputComposing) {
          self._syncInputToRemote();
        }
      });

      if (this.container) {
        this.container.appendChild(this._inputBar);
      }
    }

    this.uploadBtn = document.createElement('div');
    this.uploadBtn.textContent = '\uD83D\uDCC1';
    this.uploadBtn.title = '上传文件到远程浏览器';
    this.uploadBtn.style.cssText = 'position:absolute;bottom:60px;right:10px;width:40px;height:40px;border-radius:50%;background:#FF9500;color:white;display:flex;align-items:center;justify-content:center;font-size:18px;cursor:pointer;z-index:9999;box-shadow:0 2px 8px rgba(0,0,0,0.3);user-select:none;';
    this.uploadBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      self._showFileManager();
    });
    if (this.container) {
      this.container.appendChild(this.uploadBtn);
    }

    this.pasteBtn = document.createElement('div');
    this.pasteBtn.style.cssText = 'position:absolute;bottom:108px;right:10px;width:40px;height:40px;border-radius:50%;background:rgba(0,0,0,0.6);color:white;display:flex;align-items:center;justify-content:center;font-size:18px;cursor:pointer;z-index:9999;user-select:none;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
    this.pasteBtn.textContent = '\uD83D\uDCCE';
    this.pasteBtn.title = '粘贴 (Ctrl+V) - 粘贴本地剪贴板内容到远程浏览器';
    this.pasteBtn.addEventListener('click', function() {
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(function(text) {
          if (text) {
            self.send({ type: 'paste', text: text });
            self._addNotification('📎 已发送粘贴指令');
          } else {
            self._addNotification('⚠️ 本地剪贴板为空');
          }
          self.pasteBtn.style.background = 'rgba(76,175,80,0.8)';
          setTimeout(function() { self.pasteBtn.style.background = 'rgba(0,0,0,0.6)'; }, 1000);
        }).catch(function() {
          self._addNotification('⚠️ 无法读取剪贴板，请手动 Ctrl+V');
          self.pasteBtn.style.background = 'rgba(255,59,48,0.8)';
          setTimeout(function() { self.pasteBtn.style.background = 'rgba(0,0,0,0.6)'; }, 1000);
        });
      } else {
        self.send({ type: 'event', event: { type: 'keydown', data: { key: 'v', code: 'KeyV', ctrlKey: true } } });
        self.send({ type: 'event', event: { type: 'keyup', data: { key: 'v', code: 'KeyV', ctrlKey: true } } });
        self._addNotification('📎 已发送粘贴指令');
        self.pasteBtn.style.background = 'rgba(76,175,80,0.8)';
        setTimeout(function() { self.pasteBtn.style.background = 'rgba(0,0,0,0.6)'; }, 1000);
      }
    });
    if (this.container) {
      this.container.appendChild(this.pasteBtn);
    }

    this.copyBtn = document.createElement('div');
    this.copyBtn.style.cssText = 'position:absolute;bottom:156px;right:10px;width:40px;height:40px;border-radius:50%;background:rgba(0,0,0,0.6);color:white;display:flex;align-items:center;justify-content:center;font-size:18px;cursor:pointer;z-index:9999;user-select:none;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
    this.copyBtn.textContent = '\uD83D\uDCCB';
    this.copyBtn.title = '复制 (Ctrl+C) - 复制远程浏览器选中内容到本地';
    this.copyBtn.addEventListener('click', function() {
      self.send({ type: 'event', event: { type: 'keydown', data: { key: 'c', code: 'KeyC', ctrlKey: true } } });
      self.send({ type: 'event', event: { type: 'keyup', data: { key: 'c', code: 'KeyC', ctrlKey: true } } });
      self.copyBtn.style.background = 'rgba(76,175,80,0.8)';
      setTimeout(function() { self.copyBtn.style.background = 'rgba(0,0,0,0.6)'; }, 1000);
      self._addNotification('📋 已发送复制指令...');
      self._pendingLocalCopy = true;
    });
    if (this.container) {
      this.container.appendChild(this.copyBtn);
    }

    this.cursorBtn = document.createElement('div');
    this.cursorBtn.id = 'bv-cursor-button';
    this.cursorBtn.style.cssText = 'position:absolute;bottom:204px;right:10px;width:44px;height:28px;border-radius:14px;background:rgba(0,0,0,0.6);color:white;display:flex;align-items:center;justify-content:center;font-size:11px;cursor:pointer;z-index:9999;user-select:none;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
    this.cursorBtn.textContent = '光标';
    this.cursorBtn.title = '校准并开启远端光标';
    this.cursorBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      self._startRemoteCursorCalibration();
    });
    if (this.container) {
      this.container.appendChild(this.cursorBtn);
    }

    this._cursorCalibrationBar = document.createElement('div');
    this._cursorCalibrationBar.style.cssText = 'position:absolute;left:10px;right:10px;bottom:10px;display:none;align-items:center;gap:8px;background:rgba(15,23,42,0.95);color:white;padding:10px 12px;border-radius:10px;z-index:10001;font:12px/1.4 system-ui,-apple-system,sans-serif;';
    this._cursorCalibrationBar.innerHTML =
      '<span id="bv-cursor-calibration-text" style="flex:1">校准：服务端正在验证光标映射...</span>' +
      '<button data-action="cancel" style="border:0;border-radius:6px;padding:6px 10px;background:#dc2626;color:#fff;cursor:pointer;">取消</button>';
    this._cursorCalibrationBar.addEventListener('click', function(e) {
      e.stopPropagation();
      var action = e.target.getAttribute('data-action');
      if (action === 'cancel') self._finishRemoteCursorCalibration(false);
    });
    if (this.container) {
      this.container.appendChild(this._cursorCalibrationBar);
    }

    this._createRemoteKeyboard();

    this.tabBar = document.createElement('div');
    this.tabBar.style.cssText = 'position:absolute;top:0;left:0;right:0;background:rgba(0,0,0,0.85);display:flex;align-items:center;overflow-x:auto;z-index:9998;padding:0 4px;height:32px;gap:2px;backdrop-filter:blur(4px);';
    this.tabBar.id = 'bv-tab-bar';
    if (this.container) {
      this.container.style.paddingTop = '32px';
      this.container.appendChild(this.tabBar);
    }
    this._updateTabs([{ id: 'default', title: '当前页面', active: true }]);

    var self = this;

    // --- Notification bell & panel ---
    this._notifBtn = document.createElement('div');
    this._notifBtn.style.cssText = 'position:absolute;top:4px;right:4px;width:28px;height:28px;border-radius:50%;background:rgba(0,0,0,0.6);color:white;display:flex;align-items:center;justify-content:center;font-size:14px;cursor:pointer;z-index:9999;user-select:none;';
    this._notifBtn.textContent = '\uD83D\uDD14';
    this._notifBtn.title = '剪贴板 & 通知';

    this._notifBadge = document.createElement('span');
    this._notifBadge.style.cssText = 'position:absolute;top:-2px;right:-2px;background:#FF3B30;color:white;font-size:10px;min-width:14px;height:14px;border-radius:7px;display:none;align-items:center;justify-content:center;padding:0 3px;line-height:14px;';
    this._notifBtn.appendChild(this._notifBadge);
    if (this.container) this.container.appendChild(this._notifBtn);

    this._notifPanel = document.createElement('div');
    this._notifPanel.style.cssText = 'position:absolute;top:36px;right:4px;width:320px;max-height:300px;background:white;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,0.2);z-index:10000;display:none;overflow-y:auto;';
    this._notifPanel.innerHTML = '<div style="padding:12px 16px;border-bottom:1px solid #eee;font-size:14px;font-weight:600;">\uD83D\uDCCB 剪贴板 & 通知</div><div id="bv-notif-list" style="padding:8px;"></div>';
    if (this.container) this.container.appendChild(this._notifPanel);

    this._notifCount = 0;
    this._notifications = [];

    this._notifBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      var panel = self._notifPanel;
      panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      self._notifCount = 0;
      self._notifBadge.style.display = 'none';
    });

    document.addEventListener('click', function(e) {
      if (!self._notifPanel.contains(e.target) && e.target !== self._notifBtn && !self._notifBtn.contains(e.target)) {
        self._notifPanel.style.display = 'none';
      }
    });

    this._addNotification = function(text) {
      self._notifications.unshift({ text: text, time: new Date().toLocaleTimeString() });
      if (self._notifications.length > 20) self._notifications.pop();
      self._notifCount++;
      self._notifBadge.textContent = self._notifCount;
      self._notifBadge.style.display = 'flex';

      var list = self._notifPanel.querySelector('#bv-notif-list');
      if (list) {
        var item = document.createElement('div');
        item.style.cssText = 'padding:8px 12px;border-bottom:1px solid #f0f0f0;font-size:13px;cursor:pointer;';
        item.innerHTML = '<div style="color:#333;word-break:break-all;">' + text.replace(/</g, '&lt;') + '</div><div style="color:#999;font-size:11px;margin-top:2px;">' + new Date().toLocaleTimeString() + ' \u00B7 \u70B9\u51FB\u590D\u5236\u5230\u672C\u5730</div>';
        item.addEventListener('click', function() {
          var pureText = text.replace(/^\uD83D\uDCCB \u590D\u5236: /, '');
          navigator.clipboard.writeText(pureText).then(function() {
            item.style.background = '#e8f8ee';
            var lastDiv = item.querySelector('div:last-child');
            if (lastDiv) lastDiv.textContent = '\u2705 \u5DF2\u590D\u5236\u5230\u672C\u5730';
          });
        });
        list.insertBefore(item, list.firstChild);
      }
    };

    this._tabPollInterval = setInterval(function() {
      if (self.eventsWs && self.eventsWs.readyState === 1) {
        self.send({ type: 'tab', action: 'list' });
      }
    }, 2000);

    var isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth < 768;
    if (isMobile && this.container) {
      var mobileBar = document.createElement('div');
      mobileBar.id = 'bv-mobile-bar';
      mobileBar.style.cssText = 'position:fixed;bottom:0;left:0;right:0;background:rgba(0,0,0,0.92);padding:8px 12px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;z-index:10000;backdrop-filter:blur(10px);';

      var urlInput = document.createElement('input');
      urlInput.type = 'url';
      urlInput.placeholder = '输入网址...';
      urlInput.style.cssText = 'flex:1;width:100%;padding:8px 12px;border:1px solid rgba(255,255,255,0.2);border-radius:8px;background:rgba(255,255,255,0.1);color:white;font-size:14px;outline:none;';
      var navigateForm = document.createElement('form');
      navigateForm.style.cssText = 'order:99;flex:1 1 100%;min-width:0;display:flex;margin:0;padding:0;';
      navigateForm.addEventListener('submit', function(e) {
        e.preventDefault();
        var url = urlInput.value.trim();
        if (!url) return;
        if (!url.startsWith('http')) url = 'http://' + url;
        self.send({ type: 'navigate', data: { url: url } });
        urlInput.blur();
      });
      navigateForm.appendChild(urlInput);

      var backBtn = document.createElement('button');
      backBtn.textContent = '\u2190';
      backBtn.style.cssText = 'width:36px;height:36px;border:none;border-radius:8px;background:rgba(255,255,255,0.15);color:white;font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center;';
      backBtn.onclick = function() { self.send({ type: 'navigate', data: { action: 'goBack' } }); };

      var fwdBtn = document.createElement('button');
      fwdBtn.textContent = '\u2192';
      fwdBtn.style.cssText = backBtn.style.cssText;
      fwdBtn.onclick = function() { self.send({ type: 'navigate', data: { action: 'goForward' } }); };

      var homeBtn = document.createElement('button');
      homeBtn.textContent = '\uD83C\uDFE0';
      homeBtn.style.cssText = backBtn.style.cssText;
      homeBtn.onclick = function() {
        urlInput.value = '';
        self.send({ type: 'navigate', data: { url: 'https://www.baidu.com' } });
      };

      var uploadMbBtn = document.createElement('button');
      uploadMbBtn.textContent = '\uD83D\uDCC1';
      uploadMbBtn.title = '上传文件';
      uploadMbBtn.style.cssText = 'width:36px;height:36px;border:none;border-radius:8px;background:rgba(255,149,0,0.7);color:white;font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;';
      uploadMbBtn.onclick = function(e) {
        e.stopPropagation();
        self._showFileManager();
      };

      var copyMbBtn = document.createElement('button');
      copyMbBtn.textContent = '\uD83D\uDCCB';
      copyMbBtn.title = '复制到本地';
      copyMbBtn.style.cssText = 'width:36px;height:36px;border:none;border-radius:8px;background:rgba(255,255,255,0.15);color:white;font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;';
      copyMbBtn.onclick = function() {
        copyMbBtn.textContent = '⏳';
        self.send({ type: 'event', event: { type: 'keydown', data: { key: 'c', code: 'KeyC', ctrlKey: true } } });
        self.send({ type: 'event', event: { type: 'keyup', data: { key: 'c', code: 'KeyC', ctrlKey: true } } });
        self._addNotification('📋 已发送复制指令...');
        self._pendingLocalCopy = true;
        self._pendingLocalCopyIsMobile = true;
        setTimeout(function() {
          if (self._pendingLocalCopy) {
            self._pendingLocalCopy = false;
            copyMbBtn.textContent = '📋';
            copyMbBtn.style.background = '';
          }
        }, 3000);
      };
      self.copyMbBtn = copyMbBtn;

      var pasteMbBtn = document.createElement('button');
      pasteMbBtn.textContent = '\uD83D\uDCCE';
      pasteMbBtn.title = '粘贴到远程';
      pasteMbBtn.style.cssText = 'width:36px;height:36px;border:none;border-radius:8px;background:rgba(255,255,255,0.15);color:white;font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;';
      pasteMbBtn.onclick = function() {
        if (navigator.clipboard && navigator.clipboard.readText) {
          navigator.clipboard.readText().then(function(text) {
            if (text) {
              self.send({ type: 'paste', text: text });
              self._addNotification('📎 已发送粘贴指令');
            } else {
              self._addNotification('⚠️ 本地剪贴板为空');
            }
            pasteMbBtn.style.background = '#4caf50';
            setTimeout(function() { pasteMbBtn.style.background = ''; }, 1000);
          }).catch(function() {
            self._addNotification('📋 请长按输入框粘贴内容');
            self.hiddenInput.value = '';
            self.hiddenInput.focus();
            var pasteListener = function() {
              var val = self.hiddenInput.value;
              if (val && val !== self._lastInputValue) {
                self.send({ type: 'paste', text: val });
                self._addNotification('📎 已发送粘贴指令');
                self.hiddenInput.value = '';
                self._lastInputValue = '';
                pasteMbBtn.style.background = '#4caf50';
                setTimeout(function() { pasteMbBtn.style.background = ''; }, 1000);
                self.hiddenInput.removeEventListener('input', pasteListener);
              }
            };
            self.hiddenInput.addEventListener('input', pasteListener);
            setTimeout(function() {
              self.hiddenInput.removeEventListener('input', pasteListener);
            }, 5000);
            pasteMbBtn.style.background = '';
          });
        } else {
          self._addNotification('📋 请长按输入框粘贴内容');
          self.hiddenInput.value = '';
          self.hiddenInput.focus();
          var fallbackListener = function() {
            var val = self.hiddenInput.value;
            if (val) {
              self.send({ type: 'paste', text: val });
              self._addNotification('📎 已发送粘贴指令');
              self.hiddenInput.value = '';
              self._lastInputValue = '';
              self.hiddenInput.removeEventListener('input', fallbackListener);
            }
          };
          self.hiddenInput.addEventListener('input', fallbackListener);
          setTimeout(function() {
            self.hiddenInput.removeEventListener('input', fallbackListener);
          }, 5000);
        }
      };
      self.pasteMbBtn = pasteMbBtn;

      var touchModeBtn = document.createElement('button');
      touchModeBtn.textContent = '虚拟';
      touchModeBtn.title = '切换虚拟光标 / 直接触控';
      touchModeBtn.style.cssText = 'min-width:48px;height:36px;border:none;border-radius:8px;background:rgba(255,255,255,0.15);color:white;font-size:12px;cursor:pointer;';
      touchModeBtn.onclick = function() {
        self._setTouchMode(self._touchMode === 'touchpad' ? 'touch' : 'touchpad');
      };
      self._touchModeBtn = touchModeBtn;

      var keyMbBtn = document.createElement('button');
      keyMbBtn.textContent = '\u2328';
      keyMbBtn.title = '远程键盘';
      keyMbBtn.style.cssText = 'width:36px;height:36px;border:none;border-radius:8px;background:rgba(0,122,255,0.7);color:white;font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center;';
      keyMbBtn.onclick = function() { self._toggleRemoteKeyboard(); };
      self.keyMbBtn = keyMbBtn;

      mobileBar.appendChild(backBtn);
      mobileBar.appendChild(fwdBtn);
      mobileBar.appendChild(homeBtn);
      mobileBar.appendChild(uploadMbBtn);
      mobileBar.appendChild(copyMbBtn);
      mobileBar.appendChild(pasteMbBtn);
      mobileBar.appendChild(touchModeBtn);
      mobileBar.appendChild(keyMbBtn);
      mobileBar.appendChild(navigateForm);
      document.body.appendChild(mobileBar);
      [backBtn, fwdBtn, homeBtn, uploadMbBtn, copyMbBtn, pasteMbBtn, touchModeBtn, keyMbBtn].forEach(function(button) {
        button.style.flexShrink = '0';
      });

      var topBar = document.createElement('div');
      topBar.style.cssText = 'position:fixed;top:0;left:0;right:0;background:rgba(0,0,0,0.7);padding:6px 12px;display:flex;justify-content:space-between;align-items:center;z-index:10000;font-size:12px;color:white;backdrop-filter:blur(10px);';

      var statusText = document.createElement('span');
      statusText.id = 'bv-mobile-status';
      statusText.textContent = '连接中...';
      statusText.style.color = '#fbbf24';

      var backToDemo = document.createElement('a');
      backToDemo.href = '/demo';
      backToDemo.textContent = '返回 Demo';
      backToDemo.style.cssText = 'color:#60a5fa;text-decoration:none;font-weight:600;';

      topBar.appendChild(statusText);
      topBar.appendChild(backToDemo);
      document.body.appendChild(topBar);

      this._mobileStatus = statusText;

      this.container.style.marginTop = '30px';
      this.container.style.marginBottom = '96px';
      this.container.style.height = (window.innerHeight - 126) + 'px';
      this.cursorBtn.style.bottom = '12px';
    }

    if (isMobile) {
      ['kbBtn', 'uploadBtn', 'copyBtn', 'pasteBtn'].forEach(function(k) {
        if (self[k]) self[k].style.display = 'none';
      });
    }



    return this;
  }

  showUploadModal() {
    if (this._uploadModal) { this._uploadModal.style.display = 'flex'; return; }
    var self = this;
    var modal = document.createElement('div');
    modal.id = 'bv-upload-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:99999;display:flex;justify-content:center;align-items:center;padding:16px;';

    modal.innerHTML =
      '<div style="background:white;border-radius:16px;padding:24px;width:380px;max-width:95vw;max-height:85vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.3);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">' +
          '<h3 style="font-size:18px;margin:0;color:#1e293b;">\uD83D\uDCC1 上传文件到远程浏览器</h3>' +
          '<button id="bv-upload-close" style="background:none;border:none;font-size:24px;color:#999;cursor:pointer;line-height:1;padding:4px;">&times;</button>' +
        '</div>' +
        '<div id="bv-upload-dropzone" style="border:2px dashed #cbd5e1;border-radius:12px;padding:30px;text-align:center;cursor:pointer;transition:border-color 0.2s;">' +
          '<div style="font-size:36px;margin-bottom:8px;">\uD83D\uDCC4</div>' +
          '<div style="color:#64748b;font-size:14px;">点击选择或拖拽文件到这里</div>' +
          '<div style="color:#94a3b8;font-size:12px;margin-top:4px;">支持图片、文档、视频等常见格式</div>' +
          '<input type="file" id="bv-upload-input" multiple accept=".txt,.jpg,.jpeg,.png,.gif,.webp,.pdf,.csv,.json,.doc,.docx,.xls,.xlsx,.mp4,.mp3,.zip,.html,.css,.js" style="display:none;">' +
        '</div>' +
        '<div id="bv-upload-preview" style="max-height:150px;overflow-y:auto;margin-top:12px;"></div>' +
        '<div id="bv-upload-status" style="margin-top:12px;font-size:13px;display:none;padding:8px 10px;border-radius:8px;"></div>' +
        '<div style="display:flex;gap:10px;margin-top:16px;">' +
          '<button id="bv-upload-confirm" style="flex:1;padding:12px;background:#007AFF;color:white;border:none;border-radius:10px;font-size:15px;cursor:pointer;font-weight:600;display:none;">\u2705 确认上传</button>' +
          '<button id="bv-upload-cancel" style="padding:12px;background:#f1f5f9;color:#475569;border:none;border-radius:10px;font-size:15px;cursor:pointer;">取消</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    this._uploadModal = modal;

    var dropzone = modal.querySelector('#bv-upload-dropzone');
    var input = modal.querySelector('#bv-upload-input');
    var preview = modal.querySelector('#bv-upload-preview');
    var confirmBtn = modal.querySelector('#bv-upload-confirm');
    var cancelBtn = modal.querySelector('#bv-upload-cancel');
    var statusEl = modal.querySelector('#bv-upload-status');
    var closeBtn = modal.querySelector('#bv-upload-close');
    var pendingFiles = null;

    closeBtn.addEventListener('click', function() { modal.style.display = 'none'; });
    cancelBtn.addEventListener('click', function() { modal.style.display = 'none'; });

    dropzone.addEventListener('dragover', function(e) { e.preventDefault(); dropzone.style.borderColor = '#007AFF'; });
    dropzone.addEventListener('dragleave', function() { dropzone.style.borderColor = '#cbd5e1'; });
    dropzone.addEventListener('drop', function(e) {
      e.preventDefault();
      dropzone.style.borderColor = '#cbd5e1';
      handleFiles(e.dataTransfer.files);
    });
    input.addEventListener('change', function() { handleFiles(this.files); });

    function handleFiles(files) {
      if (!files || !files.length) return;
      pendingFiles = files;
      preview.innerHTML = '';
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var ext = f.name.split('.').pop().toLowerCase();
        var icon = ['jpg','jpeg','png','gif','webp'].includes(ext) ? '\uD83D\uDCF7' : ext === 'pdf' ? '\uD83D\uDCD5' : ext === 'mp4' || ext === 'mp3' ? '\uD83C\uDFA5' : ext === 'zip' ? '\uD83D\uDC86' : '\uD83D\uDCC4';
        var size = f.size < 1024 ? f.size+'B' : f.size<1048576 ? (f.size/1024).toFixed(1)+'KB' : (f.size/1048576).toFixed(1)+'MB';
        preview.innerHTML += '<div style="display:flex;align-items:center;gap:8px;padding:8px;background:#f8fafc;border-radius:8px;margin-bottom:6px;font-size:13px;"><span style="font-size:18px;">'+icon+'</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#1e293b;">'+f.name+'</span><span style="color:#94a3b8;font-size:11px;shrink:0;">'+size+'</span></div>';
      }
      confirmBtn.style.display = 'block';
    }

    window.__bvUploadConfirm = async function() {
      if (!pendingFiles || !pendingFiles.length) return;

      statusEl.style.display = 'block';
      statusEl.style.background = '#eff6ff';
      statusEl.style.color = '#007AFF';
      statusEl.textContent = '\u23F3 正在上传...';
      confirmBtn.disabled = true;
      confirmBtn.textContent = '上传中...';
      confirmBtn.style.opacity = '0.6';

      try {
        for (var i = 0; i < pendingFiles.length; i++) {
          var f = pendingFiles[i];
          statusEl.textContent = '\u23F3 ('+(i+1)+'/'+pendingFiles.length+') '+f.name;

          var formData = new FormData();
          formData.append('file', f, f.name);
          formData.append('sessionId', self.sessionId);

          var resp = await fetch('/api/files/upload-session', {
            method: 'POST',
            headers: { 'x-api-key': self.token },
            body: formData
          });
          var data = await resp.json();
          if (!resp.ok || !data.success) throw new Error(data.message || data.error || '上传失败');

          statusEl.textContent = '\u23F3 注入文件到远程浏览器...';
          try {
            var selectors = ['input[type="file"]', '#fileInput', 'input[accept]'];
            var injSuccess = false;
            var lastError = '';
            for (var si = 0; si < selectors.length; si++) {
              var injResp = await fetch('/api/sessions/' + self.sessionId + '/inject-file', {
                method: 'POST',
                headers: { 'x-api-key': self.token, 'content-type': 'application/json' },
                body: JSON.stringify({ machineFilePath: data.data.machineFilePath, selector: selectors[si] })
              });
              var injData = await injResp.json();
              if (injResp.ok && injData.data && injData.data.success) {
                injSuccess = true;
                break;
              }
              lastError = injData.message || injData.error || '当前页面没有文件上传元素，请先点击页面上的上传按钮';
            }
            if (!injSuccess) throw new Error(lastError);
          } catch (injErr) {
            throw new Error('当前页面没有文件上传元素，请先点击页面上的上传按钮');
          }
        }

        statusEl.style.background = '#f0fdf4';
        statusEl.style.color = '#16a34a';
        statusEl.textContent = '\u2705 全部上传并注入成功！';

        setTimeout(function() {
          modal.style.display = 'none';
          pendingFiles = null;
          preview.innerHTML = '';
          confirmBtn.style.display = 'none';
          confirmBtn.disabled = false;
          confirmBtn.textContent = '\u2705 确认上传';
          confirmBtn.style.opacity = '1';
          statusEl.style.display = 'none';
        }, 2000);

      } catch(err) {
        statusEl.style.background = '#fef2f2';
        statusEl.style.color = '#dc2626';
        statusEl.textContent = '\u274C ' + err.message;
        confirmBtn.disabled = false;
        confirmBtn.textContent = '\u2705 确认上传';
        confirmBtn.style.opacity = '1';
      }
    };

    confirmBtn.addEventListener('click', window.__bvUploadConfirm);
  }

  _showFileManager(allowedTypes, allowMultiple) {
    this._fmAllowedTypes = allowedTypes || null;
    if (this._fmModal) {
      if (this._fmInput) {
        this._fmInput.accept = allowedTypes || '';
        this._fmInput.multiple = allowMultiple !== false;
      }
      this._fmModal.style.display = 'flex'; this._fmRefreshList(); return;
    }
    var self = this;

    var modal = document.createElement('div');
    modal.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;';
    modal.innerHTML =
      '<div style="background:#1e1e2e;border-radius:16px;width:90%;max-width:600px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.5);color:#fff;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:16px 20px;border-bottom:1px solid rgba(255,255,255,0.1);flex-shrink:0;">' +
          '<div style="display:flex;gap:8px;align-items:center;">' +
            '<span style="font-size:16px;font-weight:600;">\uD83D\uDCC1 文件管理器</span>' +
            '<div style="display:flex;gap:4px;margin-left:12px;border:1px solid rgba(255,255,255,0.15);border-radius:6px;overflow:hidden;">' +
              '<button id="bv-fm-tab-session" class="bv-fm-tab" style="padding:4px 10px;border:none;font-size:12px;cursor:pointer;background:rgba(255,255,255,0.2);color:white;">📁 会话文件</button>' +
              '<button id="bv-fm-tab-browse" class="bv-fm-tab" style="padding:4px 10px;border:none;font-size:12px;cursor:pointer;background:transparent;color:rgba(255,255,255,0.6);">🖥️ 远程文件</button>' +
            '</div>' +
          '</div>' +
          '<span id="bv-fm-close" style="font-size:22px;cursor:pointer;color:rgba(255,255,255,0.6);line-height:1;">&times;</span>' +
        '</div>' +
        '<div style="flex:1;overflow-y:auto;padding:16px;">' +
          '<div id="bv-fm-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:12px;"></div>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;gap:10px;padding:12px 20px;border-top:1px solid rgba(255,255,255,0.1);flex-shrink:0;">' +
          '<button id="bv-fm-cancel" style="padding:8px 20px;border:none;border-radius:8px;background:rgba(255,255,255,0.1);color:rgba(255,255,255,0.7);font-size:13px;cursor:pointer;">取消</button>' +
          '<button id="bv-fm-inject" style="padding:8px 20px;border:none;border-radius:8px;background:#4caf50;color:white;font-size:13px;cursor:pointer;font-weight:600;opacity:0.4;pointer-events:none;">选择并注入</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);
    this._fmModal = modal;

    var tabSession = modal.querySelector('#bv-fm-tab-session');
    var tabBrowse = modal.querySelector('#bv-fm-tab-browse');
    if (tabSession && tabBrowse) {
      tabSession.addEventListener('click', function() {
        self._fmMode = 'session';
        tabSession.style.background = 'rgba(255,255,255,0.2)';
        tabSession.style.color = 'white';
        tabBrowse.style.background = 'transparent';
        tabBrowse.style.color = 'rgba(255,255,255,0.6)';
        self._fmRefreshList();
      });
      tabBrowse.addEventListener('click', function() {
        self._fmMode = 'browse';
        tabBrowse.style.background = 'rgba(255,255,255,0.2)';
        tabBrowse.style.color = 'white';
        tabSession.style.background = 'transparent';
        tabSession.style.color = 'rgba(255,255,255,0.6)';
        self._fmBrowseDir(self._fmCurrentPath || '/tmp');
      });
    }

    var grid = modal.querySelector('#bv-fm-grid');
    var injectBtn = modal.querySelector('#bv-fm-inject');
    var closeBtn = modal.querySelector('#bv-fm-close');
    var cancelBtn = modal.querySelector('#bv-fm-cancel');

    closeBtn.addEventListener('click', function() { modal.style.display = 'none'; });
    cancelBtn.addEventListener('click', function() { modal.style.display = 'none'; });

    this._fmGrid = grid;
    this._fmInjectBtn = injectBtn;
    this._fmSelected = null;

    var fmInput = document.createElement('input');
    fmInput.type = 'file';
    fmInput.multiple = allowMultiple !== false;
    if (allowedTypes) {
      fmInput.accept = allowedTypes;
    }
    fmInput.style.display = 'none';
    fmInput.addEventListener('change', function() { self._fmUploadHandler(this.files); });
    document.body.appendChild(fmInput);
    this._fmInput = fmInput;

    injectBtn.addEventListener('click', function() {
      var filePath = self._fmSelected;
      if (!filePath) return;
      var fileId = filePath.split('/').pop();
      injectBtn.textContent = '注入中...';
      injectBtn.style.opacity = '0.6';
      injectBtn.style.pointerEvents = 'none';
      self._fmInjectCallback = function(result) {
        if (result.success) {
          injectBtn.textContent = '\u2705 注入成功';
          setTimeout(function() { modal.style.display = 'none'; }, 800);
        } else {
          injectBtn.textContent = '\u274C 注入失败';
          injectBtn.style.opacity = '1';
          injectBtn.style.pointerEvents = 'auto';
        }
      };
      self.send({ type: 'injectFile', fileId: fileId, selector: 'input[type="file"]' });
    });

    var uploadCard = document.createElement('div');
    uploadCard.setAttribute('data-fm-upload', '');
    uploadCard.style.cssText = 'background:#2a2a3e;border-radius:8px;padding:12px;text-align:center;cursor:pointer;transition:all 0.2s;border:2px dashed rgba(255,255,255,0.2);display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100px;';
    uploadCard.innerHTML = '<div style="font-size:24px;margin-bottom:6px;">＋</div><div style="font-size:11px;color:rgba(255,255,255,0.5);">上传文件</div>';
    uploadCard.addEventListener('click', function() { self._fmUploadNew(); });
    grid.appendChild(uploadCard);

    this._fmRefreshList();
  }

  _fmRefreshList() {
    var self = this;
    if (self._fmMode === 'browse') {
      self._fmBrowseDir(self._fmCurrentPath || '/tmp');
      return;
    }
    var grid = this._fmGrid;
    while (grid.children.length > 1) {
      grid.removeChild(grid.lastChild);
    }
    self._fmSelected = null;
    self._fmInjectBtn.style.opacity = '0.4';
    self._fmInjectBtn.style.pointerEvents = 'none';
    self._fmInjectBtn.textContent = '选择并注入';

    if (!self.eventsWs || self.eventsWs.readyState !== WebSocket.OPEN) {
      var empty = document.createElement('div');
      empty.style.cssText = 'grid-column:1/-1;text-align:center;padding:40px 16px;color:rgba(255,255,255,0.4);font-size:13px;';
      empty.textContent = '暂无文件，点击"＋"上传';
      grid.appendChild(empty);
      return;
    }

    self._fmListCallback = function(files) {
      if (files.length === 0) {
        var empty = document.createElement('div');
        empty.style.cssText = 'grid-column:1/-1;text-align:center;padding:40px 16px;color:rgba(255,255,255,0.4);font-size:13px;';
        empty.textContent = '暂无文件，点击"＋"上传';
        grid.appendChild(empty);
      } else {
        files.forEach(function(f) { self._fmAddCard(f); });
      }
    };

    self.send({ type: 'fileList' });
  }

  _fmBrowseDir(dirPath) {
    var self = this;
    self._fmCurrentPath = dirPath;
    var grid = document.getElementById('bv-fm-grid');
    if (!grid) return;

    var uploadCard = grid.querySelector('[data-fm-upload]');
    grid.innerHTML = '';
    if (uploadCard) grid.appendChild(uploadCard);

    var loadingEl = document.createElement('div');
    loadingEl.style.cssText = 'grid-column:1/-1;text-align:center;color:#999;padding:20px;';
    loadingEl.textContent = '加载中...';
    grid.appendChild(loadingEl);

    self._fmBrowseCallback = function(items) {
      loadingEl.remove();

      if (dirPath && dirPath !== '/') {
        var parentCard = document.createElement('div');
        parentCard.style.cssText = 'cursor:pointer;border:2px dashed #555;border-radius:8px;padding:12px;text-align:center;color:#999;min-height:100px;display:flex;flex-direction:column;align-items:center;justify-content:center;';
        parentCard.innerHTML = '<div style="font-size:24px;">⬆️</div><div style="font-size:12px;margin-top:4px;">返回上级</div>';
        parentCard.addEventListener('click', function() {
          self._fmBrowseDir(dirPath.split('/').slice(0, -1).join('/') || '/');
        });
        grid.insertBefore(parentCard, uploadCard);
      }

      if (!items || items.length === 0) {
        var emptyEl = document.createElement('div');
        emptyEl.style.cssText = 'grid-column:1/-1;text-align:center;color:#666;padding:20px;';
        emptyEl.textContent = '空目录';
        grid.appendChild(emptyEl);
        return;
      }

      items.forEach(function(item) {
        var card = document.createElement('div');
        card.setAttribute('data-fm-path', item.path);

        if (item.isDirectory) {
          card.style.cssText = 'cursor:pointer;border:1px solid #333;border-radius:8px;padding:8px;text-align:center;color:#ccc;background:#1a1a1a;min-height:100px;display:flex;flex-direction:column;align-items:center;justify-content:center;';
          card.innerHTML = '<div style="font-size:28px;">📁</div><div style="font-size:11px;margin-top:4px;word-break:break-all;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + item.name + '</div>';
          card.addEventListener('click', function() {
            self._fmBrowseDir(item.path);
          });
        } else {
          var allowed = !self._fmAllowedTypes || self._matchesAccept(item.name, self._fmAllowedTypes);
          card.style.cssText = 'cursor:' + (allowed ? 'pointer' : 'default') + ';border:1px solid #333;border-radius:8px;padding:8px;text-align:center;color:#ccc;background:#1a1a1a;min-height:100px;display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative;' + (allowed ? '' : 'opacity:0.4;');

          var iconContainer = document.createElement('div');
          iconContainer.style.cssText = 'width:48px;height:48px;display:flex;align-items:center;justify-content:center;font-size:24px;';

          if (item.isImage) {
            var thumb = document.createElement('img');
            thumb.style.cssText = 'width:48px;height:48px;object-fit:cover;border-radius:4px;';
            thumb.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#333"/><text x="24" y="28" text-anchor="middle" fill="#666" font-size="10">IMG</text></svg>');
            iconContainer.appendChild(thumb);

            if (self._fmThumbnailCache[item.path]) {
              thumb.src = self._fmThumbnailCache[item.path];
            } else {
              self.send({ type: 'browseDir_getThumbnail', data: { path: item.path } });
              self._fmThumbnailPending = self._fmThumbnailPending || {};
              self._fmThumbnailPending[item.path] = thumb;
            }
          } else {
            var ext = item.ext || '?';
            var iconText = ext.toUpperCase().substring(0, 3);
            iconContainer.innerHTML = '<span style="color:#999;font-weight:bold;font-size:14px;background:#2a2a2a;border-radius:4px;padding:4px 8px;">' + iconText + '</span>';
          }

          card.appendChild(iconContainer);

          var nameEl = document.createElement('div');
          nameEl.style.cssText = 'font-size:11px;margin-top:4px;word-break:break-all;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
          nameEl.textContent = item.name;
          card.appendChild(nameEl);

          if (item.size) {
            var sizeEl = document.createElement('div');
            sizeEl.style.cssText = 'font-size:10px;color:#666;margin-top:2px;';
            sizeEl.textContent = item.size < 1024 ? item.size + ' B' : (item.size / 1024).toFixed(1) + ' KB';
            card.appendChild(sizeEl);
          }

          if (!allowed) {
            var lockEl = document.createElement('div');
            lockEl.style.cssText = 'position:absolute;top:4px;right:4px;font-size:10px;color:#FF3B30;';
            lockEl.textContent = '🔒';
            card.appendChild(lockEl);
          }

          if (allowed) {
            card.addEventListener('click', function() {
              var prev = grid.querySelector('[data-fm-path][style*="border-color: rgb(76"]');
              if (prev) prev.style.borderColor = '#333';
              card.style.borderColor = '#4caf50';
              card.style.background = '#1a2a1a';
              self._fmSelected = item.path;
              self._fmInjectBtn.style.opacity = '1';
              self._fmInjectBtn.style.pointerEvents = 'auto';
            });
          }
        }

        grid.insertBefore(card, uploadCard);
      });
    };

    self.send({ type: 'browseDir', data: { path: dirPath } });
  }

  _fmAddCard(file) {
    var self = this;
    var fileName = file.fileName || file.name || '未知';
    var filePath = file.machineFilePath || file.path || file.url || '';
    var ext = fileName.split('.').pop().toLowerCase();
    var isImage = ['jpg','jpeg','png','gif','webp','bmp','svg','ico'].indexOf(ext) >= 0;

    var allowed = !self._fmAllowedTypes || self._matchesAccept(fileName, self._fmAllowedTypes);

    var card = document.createElement('div');
    card.style.cssText = 'background:#2a2a3e;border-radius:8px;padding:12px;text-align:center;cursor:pointer;transition:all 0.2s;border:2px solid transparent;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100px;position:relative;';
    if (!allowed) {
      card.style.opacity = '0.3';
    }

    var size = file.size || file.fileSize || 0;
    var sizeStr = size < 1024 ? size+'B' : size < 1048576 ? (size/1024).toFixed(1)+'KB' : (size/1048576).toFixed(1)+'MB';

    var iconContainer = document.createElement('div');
    iconContainer.style.cssText = 'width:100%;height:80px;display:flex;align-items:center;justify-content:center;margin-bottom:4px;border-radius:4px;overflow:hidden;';

    if (isImage) {
      var thumb = document.createElement('img');
      thumb.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:4px;';
      thumb.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect fill="%23333" width="80" height="80"/><text x="40" y="45" text-anchor="middle" fill="%23666" font-size="12">IMG</text></svg>';
      iconContainer.appendChild(thumb);
    } else {
      var iconLabel = '';
      var iconColor = '';
      if (['mp4','webm','mov','avi','ogg'].indexOf(ext) >= 0) {
        iconLabel = 'VID';
        iconColor = '#3b82f6';
      } else if (ext === 'pdf') {
        iconLabel = 'PDF';
        iconColor = '#ef4444';
      } else if (['mp3','wav','aac','flac'].indexOf(ext) >= 0) {
        iconLabel = 'AUD';
        iconColor = '#22c55e';
      } else {
        iconLabel = ext.toUpperCase() || '?';
        iconColor = '#6b7280';
      }
      var iconEl = document.createElement('div');
      iconEl.style.cssText = 'width:60px;height:60px;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;color:white;';
      iconEl.style.background = iconColor;
      iconEl.textContent = iconLabel;
      iconContainer.appendChild(iconEl);
    }

    var nameEl = document.createElement('div');
    nameEl.style.cssText = 'font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba(255,255,255,0.8);max-width:76px;';
    nameEl.textContent = fileName;

    var sizeEl = document.createElement('div');
    sizeEl.style.cssText = 'font-size:10px;color:rgba(255,255,255,0.4);margin-top:2px;';
    sizeEl.textContent = sizeStr;

    if (!allowed) {
      var lockEl = document.createElement('div');
      lockEl.style.cssText = 'font-size:10px;color:rgba(255,255,255,0.3);margin-top:2px;';
      lockEl.textContent = '\u26D4 \u4E0D\u652F\u6301';
      card.appendChild(iconContainer);
      card.appendChild(nameEl);
      card.appendChild(sizeEl);
      card.appendChild(lockEl);
    } else {
      card.appendChild(iconContainer);
      card.appendChild(nameEl);
      card.appendChild(sizeEl);
      card.addEventListener('click', function() {
        var cards = self._fmGrid.querySelectorAll('[data-fm-path]');
        cards.forEach(function(c) { c.style.borderColor = 'transparent'; c.style.background = '#2a2a3e'; });
        card.style.borderColor = '#4caf50';
        card.style.background = '#1a3a2e';
        self._fmSelected = filePath;
        self._fmInjectBtn.style.opacity = '1';
        self._fmInjectBtn.style.pointerEvents = 'auto';
        self._fmInjectBtn.textContent = '\u9009\u62E9\u5E76\u6CE8\u5165: ' + fileName;
      });
      card.addEventListener('mouseenter', function() {
        if (card.style.borderColor !== '#4caf50') card.style.borderColor = '#7b68ee';
      });
      card.addEventListener('mouseleave', function() {
        if (card.style.borderColor !== '#4caf50') card.style.borderColor = 'transparent';
      });
    }

    card.dataset.fmPath = filePath;

    var copyBtn = document.createElement('div');
    copyBtn.style.cssText = 'position:absolute;top:4px;right:4px;width:22px;height:22px;border-radius:4px;background:rgba(255,255,255,0.15);display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:10px;color:#aaa;z-index:1;';
    copyBtn.textContent = '\uD83D\uDCCB';
    copyBtn.onclick = function(e) {
      e.stopPropagation();
      navigator.clipboard.writeText(fileName).catch(function(){});
      copyBtn.textContent = '\u2705';
      setTimeout(function() { copyBtn.textContent = '\uD83D\uDCCB'; }, 1000);
    };
    card.appendChild(copyBtn);

    this._fmGrid.appendChild(card);
  }

  _fmUploadNew() {
    if (this._fmInput) { this._fmInput.value = ''; this._fmInput.click(); }
  }

  _fmUploadHandler(files) {
    if (!files || !files.length) return;
    var self = this;

    var skippedNames = [];
    var validFiles = [];
    for (var i = 0; i < files.length; i++) {
      if (self._fmAllowedTypes && !self._matchesAccept(files[i].name, self._fmAllowedTypes)) {
        skippedNames.push(files[i].name);
      } else {
        validFiles.push(files[i]);
      }
    }

    if (validFiles.length === 0) {
      if (skippedNames.length === 1) {
        alert('\u4E0D\u652F\u6301\u7684\u6587\u4EF6\u7C7B\u578B: ' + skippedNames[0]);
      } else {
        alert('\u6240\u6709 ' + skippedNames.length + ' \u4E2A\u6587\u4EF6\u5747\u4E0D\u7B26\u5408\u5141\u8BB8\u7684\u6587\u4EF6\u7C7B\u578B');
      }
      return;
    }

    var grid = this._fmGrid;
    var statusText = '\u23F3 \u4E0A\u4F20\u4E2D';
    if (skippedNames.length > 0) {
      statusText += ' (' + skippedNames.length + ' \u4E2A\u6587\u4EF6\u5DF2\u8DF3\u8FC7)';
    }
    statusText += '...';
    var statusEl = document.createElement('div');
    statusEl.style.cssText = 'grid-column:1/-1;text-align:center;padding:20px;color:rgba(255,255,255,0.6);font-size:13px;';
    statusEl.textContent = statusText;
    grid.appendChild(statusEl);

    var pending = [];
    for (var i = 0; i < validFiles.length; i++) {
      (function(file) {
        var fd = new FormData();
        fd.append('sessionId', self.sessionId);
        fd.append('file', file);
        var url = '/api/files/upload-session?sessionId=' + encodeURIComponent(self.sessionId);
        pending.push(
          fetch(url, {
            method: 'POST',
            headers: { 'x-api-key': self.token },
            body: fd
          }).then(function(r) {
            if (!r.ok) return r.text().then(function(t) { throw new Error(t || 'Upload failed'); });
            return r.json();
          })
        );
      })(validFiles[i]);
    }

    Promise.all(pending)
    .then(function() {
      var msg = '\u2705 \u4E0A\u4F20\u5B8C\u6210';
      if (skippedNames.length > 0) {
        msg += ' (' + skippedNames.length + ' \u4E2A\u6587\u4EF6\u56E0\u7C7B\u578B\u4E0D\u652F\u6301\u5DF2\u8DF3\u8FC7)';
      }
      statusEl.textContent = msg;
      self._fmRefreshList();
    })
    .catch(function(err) {
      statusEl.textContent = '\u274C ' + (err.message || '上传失败');
      statusEl.style.color = '#ef4444';
      setTimeout(function() { if (statusEl.parentNode) statusEl.parentNode.removeChild(statusEl); }, 3000);
    });
  }

  _matchesAccept(filename, accept) {
    if (!accept) return true;
    var e = filename.split('.').pop().toLowerCase();
    var parts = accept.split(',').map(function(s) { return s.trim().toLowerCase(); });
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === '*/*' || p === '*') return true;
      if (p.indexOf('/') >= 0) {
        var cat = p.split('/')[0];
        if (cat === 'image' && ['jpg','jpeg','png','gif','webp','bmp','svg','ico'].indexOf(e) >= 0) return true;
        if (cat === 'video' && ['mp4','webm','ogg','avi','mov'].indexOf(e) >= 0) return true;
        if (cat === 'audio' && ['mp3','wav','ogg','aac','flac'].indexOf(e) >= 0) return true;
        if (p === 'application/pdf' && e === 'pdf') return true;
        if (p === 'text/*' && ['txt','csv','json','xml','html','css','js','md'].indexOf(e) >= 0) return true;
      } else if (p === '.' + e) {
        return true;
      }
    }
    return false;
  }

  _connectStream() {
    var wsBase = this.protocol + '//' + this.wsHost;
    var statusEl = this.container.querySelector('#bv-status');
    var self = this;

    var tokenQuery = this.token ? '?token=' + encodeURIComponent(this.token) : '';
    this.streamWs = new WebSocket(wsBase + '/ws/' + this.sessionId + '/stream' + tokenQuery);
    this.streamWs.binaryType = 'arraybuffer';

    this.streamWs.onmessage = function (e) {
      if (e.data instanceof ArrayBuffer) {
        self.frameCount++;
        self._frameCount++;
        self.fpsFrameCount++;
        self.bandwidthBytes += e.data.byteLength;
        var now = Date.now();
        if (now - self.lastFpsTime >= 1000) {
          self.currentFps = Math.round(self.fpsFrameCount * 1000 / (now - self.lastFpsTime));
          self.fpsFrameCount = 0;
          self.lastFpsTime = now;
        }
        if (now - self.lastBandwidthTime >= 1000) {
          self.currentBandwidth = Math.round(self.bandwidthBytes / 1024);
          self.bandwidthBytes = 0;
          self.lastBandwidthTime = now;
        }
        if (self.fpsFrameCount === 0 || self.frameCount <= 5 || self.frameCount % 30 === 0) {
          self._updateStatus(statusEl);
        }
        var mime = 'image/webp'; // default for CDP screencast
        if (e.data instanceof ArrayBuffer && e.data.byteLength >= 4) {
          var arr = new Uint8Array(e.data, 0, 4);
          // JPEG magic: FF D8 FF
          if (arr[0] === 0xFF && arr[1] === 0xD8 && arr[2] === 0xFF) mime = 'image/jpeg';
          // PNG magic: 89 50 4E 47
          else if (arr[0] === 0x89 && arr[1] === 0x50 && arr[2] === 0x4E && arr[3] === 0x47) mime = 'image/png';
          // WebP magic: RIFF....WEBP
          else if (arr[0] === 0x52 && arr[1] === 0x49 && arr[2] === 0x46 && arr[3] === 0x46) mime = 'image/webp';
        }
        self._pendingFrameBlob = new Blob([e.data], { type: mime });
        self._frameArrivedAt = performance.now();
        self._scheduleFrameRender();
        // Recalculate cursor position on each frame (img may resize after navigation)
        if (self.showLocalCursor && self._cursorLayer) {
          var vpW = self._viewport.offsetWidth;
          var vpH = self._viewport.offsetHeight;
          if (vpW > 0 && vpH > 0) {
            if (!self._cursorInitialized) {
              self._cursorX = vpW / 2;
              self._cursorY = vpH / 2;
              self._cursorInitialized = true;
            }
            // 始终 clamp 到 viewport 范围（处理 viewport resize）
            self._cursorX = Math.max(0, Math.min(vpW, self._cursorX));
            self._cursorY = Math.max(0, Math.min(vpH, self._cursorY));
            self.cursor.style.left = self._cursorX + 'px';
            self.cursor.style.top = self._cursorY + 'px';
            self.cursor.style.display = 'block';
          }
        }
      } else if (typeof e.data === 'string') {
        try {
          var msg = JSON.parse(e.data);
          if (msg.type === 'session_ended') {
            statusEl.textContent = '会话结束: ' + (msg.data?.reason || '未知');
            statusEl.style.color = '#f87171';
          } else if (msg.type === 'streamAdapted') {
            self._adaptiveStreamConfig = msg.config;
            self._updateStatus(statusEl);
          } else {
            statusEl.textContent = '文本: ' + String(e.data).substring(0, 50);
          }
        } catch {
          statusEl.textContent = '文本: ' + String(e.data).substring(0, 50);
        }
      }
    };

    this._streamStatsTimer = setInterval(function() {
      if (self.streamWs && self.streamWs.readyState === WebSocket.OPEN) {
        var renderMs = self._renderSamples.length
          ? Math.round(self._renderSamples.reduce(function(total, value) { return total + value; }, 0) / self._renderSamples.length)
          : 0;
        self.sendStreamStats({
          fps: self.currentFps,
          kbps: self.currentBandwidth,
          renderMs: renderMs,
          bufferedBytes: self.streamWs.bufferedAmount
        });
      }
    }, 2000);

    this.streamWs.onopen = function () {
      statusEl.textContent = 'Stream 已连接...';
      if (self.loadingIndicator) {
        self.loadingIndicator.style.display = 'none';
      }
      if (self._mobileStatus) {
        self._mobileStatus.textContent = '已连接';
        self._mobileStatus.style.color = '#4ade80';
      }
    };
    this.streamWs.onerror = function (e) {
      statusEl.textContent = 'Stream 错误';
      console.error('[BV] stream ws error', e);
      if (self.errorIndicator && self._frameCount === 0) {
        self.errorIndicator.style.display = 'block';
        var errorText = self.errorIndicator.querySelector('#error-text');
        if (errorText) errorText.textContent = '连接失败，请检查网络';
      }
      if (self.loadingIndicator) { self.loadingIndicator.style.display = 'none'; }
    };
    this.streamWs.onclose = function (e) {
      statusEl.textContent = 'Stream 断开 (' + e.code + ')';
      console.log('[BV] stream ws close', e.code, e.reason);
      if (self.loadingIndicator) { self.loadingIndicator.style.display = 'none'; }

      if (!self._frameCount && self._reconnectAttempts < self._maxReconnectAttempts) {
        self._reconnectAttempts++;
        if (self.errorIndicator) {
          self.errorIndicator.style.display = 'block';
          var et = self.errorIndicator.querySelector('#error-text');
          if (et) et.textContent = '连接失败，' + (self._maxReconnectAttempts - self._reconnectAttempts + 1) + ' 秒后自动重试... (' + (e.code || '?') + ')';
        }
        setTimeout(function() {
          self._connectStream();
        }, 2000 * self._reconnectAttempts);
      } else if (self.errorIndicator && self._frameCount === 0) {
        self.errorIndicator.style.display = 'block';
        var errText = self.errorIndicator.querySelector('#error-text');
        if (errText) errText.textContent = e.code === 1006 ? '网络断开，请检查连接' : e.code === 1005 ? '协议版本不支持' : '连接失败 (' + (e.code || '?') + ')';
      }
    };
  }

  _scheduleFrameRender() {
    if (this._frameRenderScheduled) return;
    this._frameRenderScheduled = true;
    var self = this;
    requestAnimationFrame(function() {
      self._frameRenderScheduled = false;
      if (!self._pendingFrameBlob) return;

      var url = URL.createObjectURL(self._pendingFrameBlob);
      self._pendingFrameBlob = null;
      if (self.lastBlobUrl) URL.revokeObjectURL(self.lastBlobUrl);
      self.lastBlobUrl = url;
      self.img.src = url;
      self._renderSamples.push(performance.now() - self._frameArrivedAt);
      if (self._renderSamples.length > 10) self._renderSamples.shift();
    });
  }

  _startRemoteCursorCalibration() {
    if (this.remoteCursorEnabled) {
      this.send({
        type: 'updateConfig',
        data: { remoteCursor: false, remoteCursorPreview: false, remoteCursorCalibrated: false }
      });
      this.cursorBtn.style.background = 'rgba(0,0,0,0.6)';
      this.cursorBtn.textContent = '光标';
      return;
    }

    if (this.remoteCursorCalibrating) return;
    this.remoteCursorCalibrating = true;
    this._cursorCalibrationBar.style.display = 'flex';
    this._setCursorCalibrationText('校准：等待服务端验证点位...');
    this.cursorBtn.style.background = 'rgba(37,99,235,0.85)';
    this.cursorBtn.textContent = '校准中';
    this.send({ type: 'calibrateRemoteCursor', action: 'start' });

    var self = this;
    this._cursorCalibrationTimer = setTimeout(function() {
      self._finishRemoteCursorCalibration(false);
    }, 10000);
  }

  _finishRemoteCursorCalibration(passed, notifyServer = true) {
    if (!this.remoteCursorCalibrating) return;
    this.remoteCursorCalibrating = false;
    clearTimeout(this._cursorCalibrationTimer);
    this._cursorCalibrationBar.style.display = 'none';

    if (!passed) {
      if (notifyServer) this.send({ type: 'calibrateRemoteCursor', action: 'cancel' });
      this.cursorBtn.style.background = 'rgba(0,0,0,0.6)';
      this.cursorBtn.textContent = '光标';
    } else {
      this._addNotification('远端光标服务端校准通过');
    }
  }

  _handleCursorCalibrationChallenge(data) {
    var self = this;
    this.remoteCursorCalibrating = true;
    this._cursorCalibrationBar.style.display = 'flex';
    this.cursorBtn.style.background = 'rgba(37,99,235,0.85)';
    this.cursorBtn.textContent = '校准中';
    this._setCursorCalibrationText(
      '校准：服务端验证第 ' + ((data.index || 0) + 1) + '/' + (data.total || 3) + ' 个点位...'
    );
    clearTimeout(this._cursorCalibrationTimer);
    this._cursorCalibrationTimer = setTimeout(function() {
      self._finishRemoteCursorCalibration(false, false);
    }, Math.max(100, data.timeoutMs || 10000));
    this._moveLocalCursorToRemote(data.x, data.y);
  }

  _abortRemoteCursorCalibration() {
    if (this.remoteCursorCalibrating) {
      this._finishRemoteCursorCalibration(false, false);
    }
  }

  _setCursorCalibrationText(text) {
    var label = this._cursorCalibrationBar.querySelector('#bv-cursor-calibration-text');
    if (label) label.textContent = text;
  }

  _moveLocalCursorToRemote(remoteX, remoteY) {
    var imageRect = this.img.getBoundingClientRect();
    // 与 getRemoteCoords 同一个兜底：换帧瞬间 naturalWidth/Height 是 0 时用上一帧尺寸。
    // 这里只影响本地校准光标画在哪（发给远端的 remoteX/remoteY 原样透传），错了光标会闪到画面角落
    var naturalWidth = this.img.naturalWidth || this._lastDecodedFrame.width || 1;
    var naturalHeight = this.img.naturalHeight || this._lastDecodedFrame.height || 1;
    var scale = Math.min(imageRect.width / naturalWidth, imageRect.height / naturalHeight);
    var renderedWidth = naturalWidth * scale;
    var renderedHeight = naturalHeight * scale;
    var offsetX = imageRect.left + (imageRect.width - renderedWidth) / 2;
    var offsetY = imageRect.top + (imageRect.height - renderedHeight) / 2;
    var viewportRect = this._viewport.getBoundingClientRect();

    this._cursorX = offsetX + remoteX * scale - viewportRect.left;
    this._cursorY = offsetY + remoteY * scale - viewportRect.top;
    this._cursorInitialized = true;
    this.cursor.style.left = this._cursorX + 'px';
    this.cursor.style.top = this._cursorY + 'px';
    this.cursor.style.display = 'block';
    this.send({ type: 'event', event: { type: 'mousemove', data: { x: remoteX, y: remoteY } } });
  }

  _isLocalTextInput(target) {
    return target === this.hiddenInput || target === this._inputField || target === this._keyboardPanel?.querySelector('input');
  }

  connect() {
    if (!this.container) this.mount();

    this._connectStream();

    var wsBase = this.protocol + '//' + this.wsHost;
    var statusEl = this.container.querySelector('#bv-status');
    var self = this;

    // Events WS — 发送鼠标/键盘事件
    var tokenQuery = this.token ? '?token=' + encodeURIComponent(this.token) : '';
    this.eventsWs = new WebSocket(wsBase + '/ws/' + this.sessionId + '/events' + tokenQuery);

    this.eventsWs.onopen = function () {
      self.connected = true;
      statusEl.textContent = '✅ 已连接';
      statusEl.style.color = '#4ade80';
      self.send({ type: 'event', event: { type: 'init', data: {} } });
    };

    this.eventsWs.onmessage = function (e) {
      try {
        var msg = JSON.parse(e.data);
        if (msg.type === 'navigate') {
          console.log('[BV] navigate:', msg.data?.url);
        } else if (msg.type === 'configSync') {
          var config = msg.config || msg.data || {};
          console.log('[V] configSync:', config);
          self.remoteCursorEnabled = config.remoteCursor === true;
          if (config.touchMode) {
            self._touchMode = config.touchMode === 'touch' ? 'touch' : 'touchpad';
            if (self._touchModeBtn) {
              self._touchModeBtn.textContent = self._touchMode === 'touch' ? '直触' : '虚拟';
              self._touchModeBtn.style.background = self._touchMode === 'touch' ? 'rgba(37,99,235,0.8)' : 'rgba(255,255,255,0.15)';
            }
          }
          if (!self.remoteCursorEnabled && config.remoteCursorPreview !== true) {
            self._abortRemoteCursorCalibration();
          }
          if (self.cursorBtn) {
            self.cursorBtn.style.background = self.remoteCursorEnabled ? 'rgba(22,163,74,0.85)' : 'rgba(0,0,0,0.6)';
            self.cursorBtn.textContent = self.remoteCursorEnabled ? '已校准' : '光标';
          }
        } else if (msg.type === 'cursorCalibrationChallenge') {
          self._handleCursorCalibrationChallenge(msg.event || msg.data);
        } else if (msg.type === 'cursorCalibrationCompleted') {
          self.remoteCursorEnabled = true;
          self._finishRemoteCursorCalibration(true, false);
          self.cursorBtn.style.background = 'rgba(22,163,74,0.85)';
          self.cursorBtn.textContent = '已校准';
        } else if (msg.type === 'cursorCalibrationFailed') {
          self._abortRemoteCursorCalibration();
        } else if (msg.type === 'tabList') {
          if (msg.tabs && msg.tabs.length > 0) {
            self._updateTabs(msg.tabs);
          }
        } else if (msg.type === 'clipboard') {
          var clipText = (msg.event && msg.event.text) || (msg.data && msg.data.text) || '';
          if (clipText) {
            self._addNotification('\uD83D\uDCCB \u5DF2\u590D\u5236: ' + clipText.substring(0, 50));
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(clipText).catch(function() {});
            }
            if (self._pendingLocalCopy) {
              self._pendingLocalCopy = false;
              var isMobilePaste = self._pendingLocalCopyIsMobile || false;
              self._pendingLocalCopyIsMobile = false;
              if (isMobilePaste && self.copyMbBtn) {
                self.copyMbBtn.style.background = '#4caf50';
                self.copyMbBtn.textContent = '\u2705';
                setTimeout(function() {
                  if (self.copyMbBtn) {
                    self.copyMbBtn.style.background = '';
                    self.copyMbBtn.textContent = '\uD83D\uDCCB';
                  }
                }, 1500);
              } else if (self.copyBtn) {
                self.copyBtn.style.background = 'rgba(76,175,80,0.8)';
                self.copyBtn.textContent = '\u2705';
                setTimeout(function() {
                  if (self.copyBtn) {
                    self.copyBtn.style.background = 'rgba(0,0,0,0.6)';
                    self.copyBtn.textContent = '\uD83D\uDCCB';
                  }
                }, 1500);
              }
            }
          }
        } else if (msg.type === 'filechooser') {
          // 服务端将 accept/multiple 放在 msg.event 中（与 form.field 一致）
          var fcData = msg.event || msg.data || {};
          self._showFileManager(fcData.accept, fcData.multiple);
        } else if (msg.type === 'injectResult') {
          if (self._fmInjectCallback) {
            self._fmInjectCallback(msg.event || {});
            self._fmInjectCallback = null;
          }
        } else if (msg.type === 'form.field') {
          var fieldData = msg.event || msg.data || {};
          self._focusedSelector = fieldData.selector || null;
          self._focusedFrameSelector = fieldData.frameSelector || null;
          self._focusedTag = fieldData.tag || null;
          console.log('[BV] form.field:', self._focusedSelector, 'tag:', self._focusedTag, 'value:', fieldData.value);

          // 移动端：弹出可见输入框，填入远程当前值
          if (self.cursorOffset > 0 && (fieldData.tag === 'input' || fieldData.tag === 'textarea')) {
            // 不弹 file/password/reset/submit/button/hidden 类型的 input
            var inputType = (fieldData.type || 'text').toLowerCase();
            if (['file', 'password', 'reset', 'submit', 'button', 'hidden', 'checkbox', 'radio', 'range', 'color'].indexOf(inputType) === -1) {
              var remoteVal = fieldData.value || '';
              // 更新 placeholder
              self._inputField.setAttribute('placeholder', fieldData.placeholder || '输入内容...');
              self._showInputBar(remoteVal);
            }
          }
          // PC 端：focus hidden input
          if (self.cursorOffset === 0 && (fieldData.tag === 'input' || fieldData.tag === 'textarea')) {
            self.hiddenInput.focus();
          }
        } else if (msg.type === 'response' && msg.requestType === 'fileList') {
          if (self._fmListCallback) {
            self._fmListCallback(msg.data && msg.data.files ? msg.data.files : []);
            self._fmListCallback = null;
          }
        } else if (msg.type === 'response' && msg.requestType === 'browseDir') {
          if (self._fmBrowseCallback) {
            self._fmBrowseCallback(msg.data && msg.data.items ? msg.data.items : []);
            self._fmBrowseCallback = null;
          }
        } else if (msg.type === 'response' && msg.requestType === 'browseDir_getThumbnail') {
          if (msg.data && msg.data.dataUrl && self._fmThumbnailPending) {
            if (msg.data.path) {
              self._fmThumbnailCache[msg.data.path] = msg.data.dataUrl;
            }
            Object.keys(self._fmThumbnailPending).forEach(function(p) {
              if (self._fmThumbnailCache[p]) {
                self._fmThumbnailPending[p].src = self._fmThumbnailCache[p];
              }
            });
          }
        }
      } catch {}
    };

    this.eventsWs.onclose = function () {
      self.connected = false;
      statusEl.textContent = '断开连接';
      statusEl.style.color = '#f87171';
    };

    this.eventsWs.onerror = function (e) {
      console.error('[BV] events ws error', e);
    };

    // 绑定鼠标/键盘事件
    this._bindMouseEvents();
  }

  _queueMouseMove(coords) {
    this._lastMouseMove = coords;
    if (this._mouseMoveTimer) return;

    var self = this;
    this._mouseMoveTimer = setTimeout(function() {
      self._mouseMoveTimer = null;
      if (!self._lastMouseMove) return;
      self.send({ type: 'event', event: { type: 'mousemove', data: self._lastMouseMove } });
      self._lastMouseMove = null;
    }, 16);
  }

  _bindMouseEvents() {
    var self = this;
    var img = this.img;

    function getRemoteCoords(clientX, clientY) {
      var rect = self.img.getBoundingClientRect();
      // 换帧瞬间（img.src 已换成新 blob、新图还没解码完）naturalWidth/naturalHeight 是 0，
      // 原来直接落到 || 1，算出的坐标是 (0, 0)，点击会打到远程页面左上角。
      // 这时用上一帧解码完的尺寸兜底：换帧不改画面宽高比，映射结果和上一帧一致
      var naturalWidth = self.img.naturalWidth || self._lastDecodedFrame.width || 1;
      var naturalHeight = self.img.naturalHeight || self._lastDecodedFrame.height || 1;
      var scale = Math.min(rect.width / naturalWidth, rect.height / naturalHeight);
      var renderedWidth = naturalWidth * scale;
      var renderedHeight = naturalHeight * scale;
      var offsetX = rect.left + (rect.width - renderedWidth) / 2;
      var offsetY = rect.top + (rect.height - renderedHeight) / 2;
      return {
        x: Math.max(0, Math.min(naturalWidth - 1, Math.round((clientX - offsetX) / renderedWidth * naturalWidth))),
        y: Math.max(0, Math.min(naturalHeight - 1, Math.round((clientY - offsetY) / renderedHeight * naturalHeight)))
      };
    }

    function getCoords(e) {
      return getRemoteCoords(e.clientX, e.clientY);
    }

    function getCoordsFromCursor(self) {
      var rect = self.img.getBoundingClientRect();
      return {
        x: getRemoteCoords(rect.left + self._cursorX, rect.top + self._cursorY).x,
        y: getRemoteCoords(rect.left + self._cursorX, rect.top + self._cursorY).y
      };
    }

    function updateLocalCursor(clientX, clientY) {
      if (!self.showLocalCursor || !self._cursorLayer) return;
      var viewportRect = self._viewport.getBoundingClientRect();
      self._cursorX = clientX - viewportRect.left;
      self._cursorY = clientY - viewportRect.top;
      self._cursorInitialized = true;
      self.cursor.style.left = self._cursorX + 'px';
      self.cursor.style.top = self._cursorY + 'px';
      self.cursor.style.display = 'block';
    }

    var _pcMouseMoved = false;
    var _isMobile = self.cursorOffset > 0;

    img.addEventListener('mousedown', function (e) {
      if (_isMobile) return;
      _pcMouseMoved = false;
      var c = getCoords(e);
      c.button = e.button;
      self.send({ type: 'event', event: { type: 'mousedown', data: c } });
    });

    img.addEventListener('mousemove', function (e) {
      if (_isMobile) return;
      _pcMouseMoved = true;
      var c = getCoords(e);
      updateLocalCursor(e.clientX, e.clientY);
      self._queueMouseMove(c);
    });

    img.addEventListener('mouseup', function (e) {
      if (_isMobile) return;
      var c = getCoords(e);
      c.button = e.button;
      self.send({ type: 'event', event: { type: 'mouseup', data: c } });
    });

    img.addEventListener('click', function (e) {
      if (_isMobile) return;
      // PC 上同一次按下已经在 mousedown / mouseup 里各发过一条，远程页面据此已经产生了一次 click；
      // 这里再补发一条 click 会让远程按钮被点两次（实测一次点击 = clicks 2）。
      _pcMouseMoved = false;
      e.preventDefault();
    });

    img.addEventListener('wheel', function (e) {
      e.preventDefault();
      self.send({ type: 'event', event: { type: 'wheel', data: { deltaX: e.deltaX, deltaY: e.deltaY } } });
    }, { passive: false });

    img.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      var c = getCoords(e);
      c.button = 2;
      self.send({ type: 'event', event: { type: 'contextmenu', data: c } });
    });

    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && !self._isLocalTextInput(e.target)) {
        e.preventDefault();
        if (navigator.clipboard && navigator.clipboard.readText) {
          navigator.clipboard.readText().then(function(text) {
            if (text) self.send({ type: 'paste', text: text });
          }).catch(function() {
            self.send({ type: 'event', event: { type: 'keydown', data: { key: 'v', code: 'KeyV', ctrlKey: true } } });
            self.send({ type: 'event', event: { type: 'keyup', data: { key: 'v', code: 'KeyV', ctrlKey: true } } });
            self._addNotification('⚠️ 无法读取本地剪贴板，已发送 Ctrl+V');
          });
        }
        return;
      }
      // 焦点在本地的隐藏输入框里时，可打印字符由 hiddenInput 的 input 事件同步（keydown + keyup 一起发）；
      // 这里再发一遍 keydown，远程输入框里每个字符会出现两次（实测输入 h5-typed 得到 h55--ttyyppeedd）。
      // 带Ctrl / Meta / Alt 的组合键不经过输入框，照常转发。
      var typedIntoHiddenInput =
        e.target === self.hiddenInput && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (!typedIntoHiddenInput) {
        self.send({ type: 'event', event: { type: 'keydown', data: { 
          key: e.key, 
          code: e.code,
          ctrlKey: e.ctrlKey || e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey
        } } });
      }
      if (['Tab', 'Backspace', 'F5'].includes(e.key)) e.preventDefault();
    });

    document.addEventListener('keyup', function (e) {
      self.send({ type: 'event', event: { type: 'keyup', data: { 
        key: e.key, 
        code: e.code,
        ctrlKey: e.ctrlKey || e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey
      } } });
    });

    // === Touch events ===
    var activeGestureMode = null;
    var touchStartX = 0;
    var touchStartY = 0;
    var hasMoved = false;
    var lastTapTime = 0;
    var lastTouch1 = null;
    var lastTouch2 = null;
    var lastFingerX = 0;
    var lastFingerY = 0;
    var pinchSampleStart = 0;
    var scrollAccumDist = 0;

    var touchTarget = self.cursorOffset > 0 ? self._wrapper : img;
    if (touchTarget) touchTarget.style.touchAction = 'none';

    // === Touch events (增量光标模型) ===
    var activeGestureMode = null;
    var touchStartX = 0;
    var touchStartY = 0;
    var hasMoved = false;
    var isLongPress = false;
    var lastTapTime = 0;
    var longPressTimer = null;

    // 双指数据
    var lastTouch1 = null;
    var lastTouch2 = null;
    var lastTouch1Time = 0;
    var lastTouch2Time = 0;
    var pinchSampleStart = 0;
    var scrollAccumDist = 0;

    // 单指增量数据（lastTouches）
    var lastFingerX = 0;
    var lastFingerY = 0;
    var lastFingerTime = 0;

    touchTarget.addEventListener('touchstart', function (e) {
      e.preventDefault();
      self._touchActive = true;
      self._touchLastTime = Date.now();

      if (self._touchMode === 'touch') {
        var directTouch = e.touches[0];
        var directCoords = getCoords(directTouch);
        self.send({ type: 'event', event: { type: 'mousemove', data: directCoords } });
        self._directPointerDown = false;
        longPressTimer = setTimeout(function() {
          self._directPointerDown = true;
          activeGestureMode = 'drag';
          self.send({ type: 'event', event: { type: 'mousedown', data: directCoords } });
          if (navigator.vibrate) navigator.vibrate(30);
        }, 500);
        return;
      }

      if (e.touches.length >= 2) {
        // 双指：记录数据，进入采样阶段
        lastTouch1 = { clientX: e.touches[0].clientX, clientY: e.touches[0].clientY };
        lastTouch2 = { clientX: e.touches[1].clientX, clientY: e.touches[1].clientY };
        lastTouch1Time = Date.now();
        lastTouch2Time = Date.now();
        pinchSampleStart = Date.now();
        scrollAccumDist = 0;
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        return;
      }

      // 单指按下
      var touch = e.touches[0];
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
      hasMoved = false;
      isLongPress = false;
      lastFingerX = touch.clientX;
      lastFingerY = touch.clientY;
      lastFingerTime = Date.now();

      activeGestureMode = null;

      // 光标位置不变！（增量模型：pointerdown 不修改 cursorX/Y）
      // 只在完全未初始化时设到 viewport 中心
      if (self.cursorOffset > 0) {
        if (!self._cursorInitialized) {
          var vpW = self._viewport.offsetWidth || 1;
          var vpH = self._viewport.offsetHeight || 1;
          self._cursorX = vpW / 2;
          self._cursorY = vpH / 2;
          self._cursorInitialized = true;
        }
        self.cursor.style.left = self._cursorX + 'px';
        self.cursor.style.top = self._cursorY + 'px';
        self.cursor.style.display = 'block';
        self._cursorColor = 'normal';
        self.cursor.style.background = 'rgba(255,0,0,0.5)';
        self.cursor.style.borderColor = 'rgba(255,0,0,0.8)';
      }

      // 长按检测（800ms）
      longPressTimer = setTimeout(function () {
        if (!hasMoved) {
          isLongPress = true;
          activeGestureMode = 'drag';
          if (self.cursorOffset > 0) {
            self._cursorColor = 'longpress';
            self.cursor.style.background = 'rgba(255,165,0,0.6)';
            self.cursor.style.borderColor = 'rgba(255,140,0,0.9)';
          }
          var rc = getCoordsFromCursor(self);
          rc.button = 0;
          self.send({ type: 'event', event: { type: 'mousedown', data: rc } });
          if (navigator.vibrate) navigator.vibrate(50);
        }
      }, 800);
    }, { passive: false });

    touchTarget.addEventListener('touchmove', function (e) {
      e.preventDefault();
      self._touchActive = true;
      self._touchLastTime = Date.now();

      if (self._touchMode === 'touch') {
        if (e.touches.length >= 2) {
          var directT1 = e.touches[0];
          var directT2 = e.touches[1];
          var directDistance = Math.hypot(directT1.clientX - directT2.clientX, directT1.clientY - directT2.clientY);
          if (lastTouch1 && lastTouch2) {
            var previousDistance = Math.hypot(lastTouch1.clientX - lastTouch2.clientX, lastTouch1.clientY - lastTouch2.clientY);
            if (previousDistance > 0) self._applyLocalViewerZoom(self._viewerScale * (directDistance / previousDistance));
          }
          lastTouch1 = { clientX: directT1.clientX, clientY: directT1.clientY };
          lastTouch2 = { clientX: directT2.clientX, clientY: directT2.clientY };
          lastTouch1Time = Date.now();
          return;
        }

        var movingTouch = e.touches[0];
        var movingCoords = getCoords(movingTouch);
        self.send({ type: 'event', event: { type: 'mousemove', data: movingCoords } });
        lastFingerX = movingTouch.clientX;
        lastFingerY = movingTouch.clientY;
        lastFingerTime = Date.now();
        return;
      }

      // === 双指处理 ===
      if (e.touches.length >= 2 && lastTouch1 && lastTouch2) {
        var t1 = e.touches[0];
        var t2 = e.touches[1];
        var now = Date.now();

        // 计算上一帧距离和当前帧距离
        var prevDist = Math.hypot(lastTouch1.clientX - lastTouch2.clientX, lastTouch1.clientY - lastTouch2.clientY);
        var currDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

        // 计算中心点位移（用于 scroll）
        var prevMidX = (lastTouch1.clientX + lastTouch2.clientX) / 2;
        var prevMidY = (lastTouch1.clientY + lastTouch2.clientY) / 2;
        var currMidX = (t1.clientX + t2.clientX) / 2;
        var currMidY = (t1.clientY + t2.clientY) / 2;
        var midDx = currMidX - prevMidX;
        var midDy = currMidY - prevMidY;

        // 帧间时间差
        var timeDelta = Math.max(1, now - lastTouch1Time);

        if (activeGestureMode === null) {
          // 累积 scroll 距离
          scrollAccumDist += Math.hypot(midDx, midDy);

          if (Date.now() - pinchSampleStart >= 150) {
            // 150ms 后判断模式
            var distDelta = Math.abs(currDist - prevDist);
            var zoomSpeed = distDelta / timeDelta;

            if (zoomSpeed > 0.3 && distDelta > 20) {
              activeGestureMode = 'zoom';
            } else if (scrollAccumDist > 50) {
              activeGestureMode = 'scroll';
            }
          }

          // 150ms 采样阶段也执行滚动（给用户即时反馈）
          if (activeGestureMode === null || activeGestureMode === 'scroll') {
            var scrollSpeed = Math.hypot(midDx, midDy) / timeDelta;
            var scrollAccel = 1.0 + Math.min(scrollSpeed * 0.3, 2.0);
            self.send({ type: 'event', event: { type: 'wheel', data: { deltaX: Math.round(midDx * scrollAccel), deltaY: Math.round(midDy * scrollAccel) } } });
          }
        }

        if (activeGestureMode === 'zoom') {
          var zoomDelta = (prevDist - currDist) * 0.05;
          self.send({ type: 'event', event: { type: 'wheel', data: { deltaX: 0, deltaY: Math.round(zoomDelta * 20) } } });
        } else if (activeGestureMode === 'scroll') {
          var scrollSpeed2 = Math.hypot(midDx, midDy) / timeDelta;
          var scrollAccel2 = 1.0 + Math.min(scrollSpeed2 * 0.3, 2.0);
          self.send({ type: 'event', event: { type: 'wheel', data: { deltaX: Math.round(midDx * scrollAccel2), deltaY: Math.round(midDy * scrollAccel2) } } });
        }

        lastTouch1 = { clientX: t1.clientX, clientY: t1.clientY };
        lastTouch2 = { clientX: t2.clientX, clientY: t2.clientY };
        lastTouch1Time = now;
        lastTouch2Time = now;
        return;
      }

      // === 单指处理 ===
      var touch = e.touches[0];
      var now = Date.now();

      // delta = 当前帧 - 上一帧（不是 - 起始帧）
      var dx = touch.clientX - lastFingerX;
      var dy = touch.clientY - lastFingerY;
      var timeDelta = Math.max(1, now - lastFingerTime);

      // 从按下点到现在的总距离（判断手势类型）
      var totalMove = Math.hypot(touch.clientX - touchStartX, touch.clientY - touchStartY);
      if (totalMove > 10) {
        hasMoved = true;
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
      }

      if (isLongPress) {
        // === Drag 模式：光标跟随手指（1:1，无加速）===
        activeGestureMode = 'drag';
        var vp = self._viewport;
        var vpW = vp ? vp.offsetWidth : 1;
        var vpH = vp ? vp.offsetHeight : 1;
        self._cursorX = Math.max(0, Math.min(vpW, self._cursorX + dx));
        self._cursorY = Math.max(0, Math.min(vpH, self._cursorY + dy));
        self.cursor.style.left = self._cursorX + 'px';
        self.cursor.style.top = self._cursorY + 'px';
        var c = getCoordsFromCursor(self);
        self.send({ type: 'event', event: { type: 'mousemove', data: c } });
      } else if (hasMoved) {
        // === Move 模式：光标增量 + 加速度 ===
        if (activeGestureMode === null) {
          activeGestureMode = 'move';
        }
        if (activeGestureMode === 'move') {
          var speed = Math.hypot(dx, dy) / timeDelta;  // px/ms，帧间速度
          var accelerationFactor = 1.0 + Math.min(speed * 0.5, 3.0);

          var vp = self._viewport;
          var vpW = vp ? vp.offsetWidth : 1;
          var vpH = vp ? vp.offsetHeight : 1;
          self._cursorX = Math.max(0, Math.min(vpW, self._cursorX + dx * accelerationFactor));
          self._cursorY = Math.max(0, Math.min(vpH, self._cursorY + dy * accelerationFactor));

          self.cursor.style.left = self._cursorX + 'px';
          self.cursor.style.top = self._cursorY + 'px';

          if (self._cursorColor !== 'normal' && self.cursorOffset > 0) {
            self._cursorColor = 'normal';
            self.cursor.style.background = 'rgba(255,0,0,0.5)';
            self.cursor.style.borderColor = 'rgba(255,0,0,0.8)';
          }

          // 同步发送 mousemove 到远程
          var mc = getCoordsFromCursor(self);
          self.send({ type: 'event', event: { type: 'mousemove', data: mc } });
        }
      }

      // 保存当前为"上一帧"
      lastFingerX = touch.clientX;
      lastFingerY = touch.clientY;
      lastFingerTime = now;
    }, { passive: false });

    touchTarget.addEventListener('touchend', function (e) {
      e.preventDefault();
      self._touchActive = true;
      self._touchLastTime = Date.now();
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }

      if (self._touchMode === 'touch') {
        if (e.touches.length === 0) {
          var endedTouch = e.changedTouches[0];
          var directEndCoords = getCoords(endedTouch);
          if (self._directPointerDown) {
            self.send({ type: 'event', event: { type: 'mouseup', data: directEndCoords } });
          } else if (!hasMoved) {
            directEndCoords.button = 0;
            var nowDirect = Date.now();
            directEndCoords.clickCount = nowDirect - lastTapTime < 300 ? 2 : 1;
            self.send({ type: 'event', event: { type: 'click', data: directEndCoords } });
            lastTapTime = nowDirect;
          }
        }
        self._directPointerDown = false;
        activeGestureMode = null;
        hasMoved = false;
        lastTouch1 = null;
        lastTouch2 = null;
        return;
      }

      if (e.touches.length === 0) {
        // 所有手指抬起
        if (activeGestureMode === null && !hasMoved) {
          // Tap / Double Tap
          var now = Date.now();
          var c = getCoordsFromCursor(self);
          c.button = 0;

          if (now - lastTapTime < 300) {
            c.clickCount = 2;
            self.send({ type: 'event', event: { type: 'click', data: c } });
          } else {
            c.clickCount = 1;
            self.send({ type: 'event', event: { type: 'click', data: c } });
          }
          lastTapTime = now;

        } else if (activeGestureMode === 'drag') {
          // Drag 结束：发送 mouseup
          var c = getCoordsFromCursor(self);
          c.button = 0;
          self.send({ type: 'event', event: { type: 'mouseup', data: c } });
        }

        // 重置手势状态（光标位置不变！）
        activeGestureMode = null;
        isLongPress = false;
        hasMoved = false;
        self._cursorColor = 'normal';
        if (self.cursorOffset > 0) {
          self.cursor.style.background = 'rgba(255,0,0,0.5)';
          self.cursor.style.borderColor = 'rgba(255,0,0,0.8)';
        }
        lastTouch1 = null;
        lastTouch2 = null;
      } else if (e.touches.length === 1) {
        // 双指→单指
        lastFingerX = e.touches[0].clientX;
        lastFingerY = e.touches[0].clientY;
        lastFingerTime = Date.now();
        lastTouch1 = null;
        lastTouch2 = null;
        if (activeGestureMode === 'zoom' || activeGestureMode === 'scroll') {
          activeGestureMode = null;
        }
      }
    }, { passive: false });
  }

  _updateStatus(statusEl) {
    if (!statusEl) return;
    var parts = ['已连接'];
    if (this.currentFps > 0) parts.push(this.currentFps + ' FPS');
    if (this.currentBandwidth > 0) parts.push(this.currentBandwidth + ' KB/s');
    if (this._adaptiveStreamConfig) parts.push('q' + this._adaptiveStreamConfig.quality);
    statusEl.textContent = parts.join(' · ');
    if (this._mobileStatus) {
      this._mobileStatus.textContent = '已连接 · ' + this.currentFps + ' FPS';
    }
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'bv-stats', fps: this.currentFps, bandwidth: this.currentBandwidth }, '*');
     }
   }

  _setTouchMode(mode) {
    this._touchMode = mode === 'touch' ? 'touch' : 'touchpad';
    if (this._touchModeBtn) {
      this._touchModeBtn.textContent = this._touchMode === 'touch' ? '直触' : '虚拟';
      this._touchModeBtn.style.background = this._touchMode === 'touch' ? 'rgba(37,99,235,0.8)' : 'rgba(255,255,255,0.15)';
    }
    if (this._touchMode === 'touch') {
      this.cursor.style.display = 'none';
      this._viewerScale = 1;
      this._viewport.style.transform = '';
    }
    this.send({
      type: 'updateConfig',
      data: { interactionMode: this._touchMode === 'touch' ? 'touch' : 'general_navigation', touchMode: this._touchMode }
    });
  }

  _applyLocalViewerZoom(nextScale) {
    this._viewerScale = Math.max(1, Math.min(5, nextScale));
    this._viewport.style.transformOrigin = 'center center';
    this._viewport.style.transform = this._viewerScale === 1 ? '' : `scale(${this._viewerScale})`;
  }

  _showInputBar(remoteValue) {
    if (!this._inputBar) return;
    this._inputBar.style.display = 'block';
    if (typeof remoteValue === 'string') {
      this._inputField.value = remoteValue;
    }
    // 显示字段信息
    if (this._focusedTag) {
      var tagLabel = this._focusedTag.toUpperCase();
      var placeholder = this._inputField.getAttribute('placeholder') || '';
      this._inputLabel.textContent = tagLabel;
      if (this._focusedSelector) {
        this._inputLabel.textContent = tagLabel + ': ' + this._focusedSelector.substring(0, 30);
      }
    }
    // 弹出键盘
    this._inputField.focus();
    // 光标移到末尾
    var len = this._inputField.value.length;
    this._inputField.setSelectionRange(len, len);
    // 记录初始值，用于计算增量
    this._inputBarLastValue = this._inputField.value;
  }

  _hideInputBar() {
    if (!this._inputBar) return;
    this._inputBar.style.display = 'none';
    this._inputField.value = '';
    this._inputBarLastValue = '';
    this._inputField.blur();
  }

  _createRemoteKeyboard() {
    var self = this;
    this._keyboardModifiers = { ctrl: false, alt: false, shift: false, meta: false };

    this._keyboardPanel = document.createElement('div');
    this._keyboardPanel.id = 'bv-remote-keyboard';
    this._keyboardPanel.style.cssText =
      'position:fixed;left:0;right:0;bottom:0;display:none;z-index:10002;background:rgba(15,23,42,0.97);color:#fff;' +
      'padding:10px 10px calc(10px + env(safe-area-inset-bottom));border-top:1px solid rgba(148,163,184,0.3);backdrop-filter:blur(12px);';

    var header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    var title = document.createElement('span');
    title.textContent = '远程键盘';
    title.style.cssText = 'flex:1;font:600 13px system-ui,-apple-system,sans-serif;';
    var focusBtn = document.createElement('button');
    focusBtn.textContent = '远程输入框';
    focusBtn.style.cssText = this._keyboardButtonStyle();
    focusBtn.onclick = function() { self.hiddenInput.focus(); };
    var closeBtn = document.createElement('button');
    closeBtn.textContent = '收起';
    closeBtn.style.cssText = this._keyboardButtonStyle('#dc2626');
    closeBtn.onclick = function() { self._toggleRemoteKeyboard(false); };
    header.appendChild(title);
    header.appendChild(focusBtn);
    header.appendChild(closeBtn);

    var textRow = document.createElement('div');
    textRow.style.cssText = 'display:flex;gap:6px;margin-bottom:8px;';
    var keyboardInput = document.createElement('input');
    keyboardInput.type = 'text';
    keyboardInput.placeholder = '输入文本后发送到远端';
    keyboardInput.autocomplete = 'off';
    keyboardInput.style.cssText =
      'flex:1;min-width:0;height:38px;padding:0 10px;border:1px solid rgba(148,163,184,0.35);border-radius:8px;' +
      'background:rgba(255,255,255,0.12);color:#fff;font-size:16px;outline:none;';
    var sendTextBtn = document.createElement('button');
    sendTextBtn.textContent = '发送';
    sendTextBtn.style.cssText = this._keyboardButtonStyle('#2563eb', '0 0 34px');
    sendTextBtn.onclick = function() { self._sendKeyboardText(keyboardInput.value); keyboardInput.value = ''; };
    keyboardInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        self._sendKeyboardText(keyboardInput.value);
        keyboardInput.value = '';
      }
    });
    textRow.appendChild(keyboardInput);
    textRow.appendChild(sendTextBtn);

    var keys = document.createElement('div');
    keys.style.cssText = 'display:flex;flex-direction:column;gap:5px;max-height:min(38vh,235px);overflow:auto;';
    var rows = [
      [
        { label: 'Ctrl', key: null, mod: 'ctrl' },
        { label: 'Alt', key: null, mod: 'alt' },
        { label: 'Shift', key: null, mod: 'shift' },
        { label: 'Cmd', key: null, mod: 'meta' },
        { label: 'Esc', key: 'Escape', code: 'Escape' },
        { label: 'Tab', key: 'Tab', code: 'Tab' },
        { label: 'Enter', key: 'Enter', code: 'Enter' },
        { label: '⌫', key: 'Backspace', code: 'Backspace' },
        { label: '⌦', key: 'Delete', code: 'Delete' },
        { label: 'Space', key: ' ', code: 'Space' }
      ],
      [
        { label: '←', key: 'ArrowLeft', code: 'ArrowLeft' },
        { label: '→', key: 'ArrowRight', code: 'ArrowRight' },
        { label: '↑', key: 'ArrowUp', code: 'ArrowUp' },
        { label: '↓', key: 'ArrowDown', code: 'ArrowDown' },
        { label: 'Home', key: 'Home', code: 'Home' },
        { label: 'End', key: 'End', code: 'End' },
        { label: 'PgUp', key: 'PageUp', code: 'PageUp' },
        { label: 'PgDn', key: 'PageDown', code: 'PageDown' }
      ],
      [
        { label: 'F5', key: 'F5', code: 'F5' },
        { label: 'F11', key: 'F11', code: 'F11' },
        { label: '^A', key: 'a', code: 'KeyA' },
        { label: '^C', key: 'c', code: 'KeyC' },
        { label: '^V', key: 'v', code: 'KeyV' },
        { label: '^X', key: 'x', code: 'KeyX' },
        { label: '^Z', key: 'z', code: 'KeyZ' },
        { label: '^F', key: 'f', code: 'KeyF' },
        { label: '^R', key: 'r', code: 'KeyR' }
      ]
    ];
    rows.forEach(function(row) {
      var rowEl = document.createElement('div');
      rowEl.style.cssText = 'display:grid;gap:5px;grid-template-columns:repeat(5,minmax(0,1fr));';
      row.forEach(function(spec) {
        var button = document.createElement('button');
        button.textContent = spec.label;
        button.style.cssText = self._keyboardButtonStyle();
        button.addEventListener('click', function(e) {
          e.preventDefault();
          if (spec.mod) {
            self._keyboardModifiers[spec.mod] = !self._keyboardModifiers[spec.mod];
            button.style.background = self._keyboardModifiers[spec.mod] ? 'rgba(37,99,235,0.9)' : 'rgba(255,255,255,0.12)';
            return;
          }
          if (spec.key === null) return;
          self._sendRemoteKey(spec.key, spec.code);
        });
        rowEl.appendChild(button);
      });
      keys.appendChild(rowEl);
    });

    this._keyboardPanel.appendChild(header);
    this._keyboardPanel.appendChild(textRow);
    this._keyboardPanel.appendChild(keys);
    document.body.appendChild(this._keyboardPanel);
  }

  _keyboardButtonStyle(background, boxShadow) {
    return (
      'height:34px;border:0;border-radius:8px;background:' + (background || 'rgba(255,255,255,0.12)') +
      ';color:#fff;font:500 13px system-ui,-apple-system,sans-serif;cursor:pointer;white-space:nowrap;' +
      'padding:0 8px;' + (boxShadow ? 'box-shadow:' + boxShadow + ';' : '')
    );
  }

  _toggleRemoteKeyboard(force) {
    if (!this._keyboardPanel) return;
    var show = force !== undefined ? force : this._keyboardPanel.style.display === 'none';
    this._keyboardPanel.style.display = show ? 'block' : 'none';
    if (show) this.hiddenInput.focus();
    else this.hiddenInput.blur();
  }

  _sendRemoteKey(key, code) {
    var modifiers = this._keyboardModifiers;
    var parts = [];
    if (modifiers.ctrl) parts.push('Control');
    if (modifiers.alt) parts.push('Alt');
    if (modifiers.shift) parts.push('Shift');
    if (modifiers.meta) parts.push('Meta');
    parts.push(key);
    this.send({
      type: 'event',
      event: {
        type: 'keyPress',
        data: {
          key: parts.join('+'),
          code: code,
          ctrlKey: modifiers.ctrl,
          altKey: modifiers.alt,
          shiftKey: modifiers.shift,
          metaKey: modifiers.meta
        }
      }
    });
  }

  _sendKeyboardText(text) {
    if (!text) return;
    if (this._focusedSelector) {
      var data = { value: text, replace: true };
      data.selector = this._focusedSelector;
      if (this._focusedFrameSelector) data.frameSelector = this._focusedFrameSelector;
      this.send({ type: 'event', event: { type: 'input', data: data } });
      return;
    }
    this.send({ type: 'event', event: { type: 'input', data: { value: text } } });
  }

  _syncInputToRemote() {
    var newValue = this._inputField.value;
    var oldValue = this._inputBarLastValue || '';
    this._inputBarLastValue = newValue;

    if (newValue === oldValue) return;

    // 计算差异，发送 input 事件到远程
    var inputData = {};

    // 发送完整的新值（让远程直接设置）
    inputData.value = newValue;
    inputData.replace = true; // 标记为全量替换

    if (this._focusedSelector) {
      inputData.selector = this._focusedSelector;
      if (this._focusedFrameSelector) inputData.frameSelector = this._focusedFrameSelector;
    }
    this.send({ type: 'event', event: { type: 'input', data: inputData } });
  }

  send(msg) {
    if (
      this.eventsWs &&
      this.eventsWs.readyState === WebSocket.OPEN &&
      this.eventsWs.bufferedAmount < 256 * 1024
    ) {
      this.eventsWs.send(JSON.stringify(msg));
    }
  }

  sendStreamStats(stats) {
    if (this.streamWs && this.streamWs.readyState === WebSocket.OPEN) {
      this.streamWs.send(JSON.stringify({ type: 'streamStats', stats: stats }));
    }
  }

  _updateTabs(tabs) {
    if (!this.tabBar) return;
    var self = this;
    this.tabBar.innerHTML = '';
    tabs.forEach(function(tab) {
      var el = document.createElement('div');
      el.style.cssText = 'padding:4px 12px;border-radius:6px;font-size:12px;cursor:pointer;white-space:nowrap;max-width:120px;overflow:hidden;text-overflow:ellipsis;flex-shrink:0;' +
        (tab.active ? 'background:rgba(255,255,255,0.2);color:white;' : 'color:rgba(255,255,255,0.6);');
      el.textContent = tab.title || tab.url || '新标签';
      el.title = tab.url || '';
      el.addEventListener('click', function() {
        self.send({ type: 'tab', action: 'switch', tabId: tab.id });
      });
      if (tabs.length > 1) {
        var closeBtn = document.createElement('span');
        closeBtn.textContent = ' ×';
        closeBtn.style.cssText = 'margin-left:4px;color:rgba(255,255,255,0.4);cursor:pointer;';
        closeBtn.addEventListener('click', function(e) {
          e.stopPropagation();
          self.send({ type: 'tab', action: 'close', tabId: tab.id });
        });
        el.appendChild(closeBtn);
      }
      self.tabBar.appendChild(el);
    });

    var newTab = document.createElement('button');
    newTab.textContent = '+';
    newTab.title = '新建标签页';
    newTab.style.cssText =
      'flex-shrink:0;width:26px;height:24px;border:0;border-radius:6px;background:rgba(255,255,255,0.16);color:#fff;' +
      'font-size:16px;line-height:1;cursor:pointer;';
    newTab.addEventListener('click', function(e) {
      e.stopPropagation();
      self.send({ type: 'tab', action: 'create' });
    });
    this.tabBar.appendChild(newTab);

    var activeTab = tabs.find(function(tab) { return tab.active; });
    if (activeTab) {
      var activeElement = [...this.tabBar.children].find(function(child) { return child.title === activeTab.url; });
      if (activeElement) activeElement.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }

  navigateTo(url) {
    this.send({ type: 'navigate', data: { url: url } });
  }

  disconnect() {
    if (this.streamWs) this.streamWs.close();
    if (this.eventsWs) this.eventsWs.close();
    if (this.lastBlobUrl) {
      URL.revokeObjectURL(this.lastBlobUrl);
      this.lastBlobUrl = null;
    }
    if (this._tabPollInterval) {
      clearInterval(this._tabPollInterval);
      this._tabPollInterval = null;
    }
    if (this._streamStatsTimer) {
      clearInterval(this._streamStatsTimer);
      this._streamStatsTimer = null;
    }
    if (this._notifPanel) {
      this._notifPanel.style.display = 'none';
    }
  }

  destroy() {
    this.disconnect();
    if (this.container) this.container.innerHTML = '';
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = BrowserViewer;
} else if (typeof window !== 'undefined') {
  window.BrowserViewer = BrowserViewer;
}
