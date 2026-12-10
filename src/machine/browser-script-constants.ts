export const ANTI_DETECTION_SCRIPT = `
(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });

  if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    var origEnumerate = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
    var fakeDevices = [
      { kind: 'audioinput', deviceId: 'default', groupId: 'default', label: '' },
      { kind: 'audioinput', deviceId: 'communications', groupId: 'default', label: '' },
      { kind: 'audiooutput', deviceId: 'default', groupId: 'default', label: '' },
      { kind: 'audiooutput', deviceId: 'communications', groupId: 'default', label: '' }
    ];
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      value: async function () {
        try {
          var real = await origEnumerate();
          if (real && real.length > 0) return real;
        } catch (_error) {
          // 枚举失败按无真实设备处理，回退到伪造设备列表
        }
        return fakeDevices;
      },
      configurable: true
    });
  }

  Object.defineProperty(window, 'outerWidth', { get: () => window.innerWidth });
  Object.defineProperty(window, 'outerHeight', { get: () => window.innerHeight });

  if (window.chrome && !window.chrome.runtime) {
    window.chrome.runtime = {
      connect: function () {},
      sendMessage: function () {},
      onMessage: { addListener: function () {}, removeListener: function () {} },
      id: undefined
    };
  }
})();
`;
