var { Services } = ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs');

function openMindmap() {
  if (mindmapWindow && !mindmapWindow.closed) {
    mindmapWindow.focus();
    return;
  }
  mindmapWindow = Services.ww.openWindow(
    null,
    addonRootURI + 'content/mindmap.xhtml',
    'zotero-mindmap-next',
    'chrome,dialog=no,resizable,centerscreen,width=1200,height=800',
    null
  );
}
