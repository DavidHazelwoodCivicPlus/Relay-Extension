// Toolbar icon click: ask the page's content script to open the Relay panel.
// If nothing answers (the tab was open before the extension was loaded/reloaded), inject the script into
// the tab on demand and ask again, so a page refresh is not needed. Only /Admin/ pages are touched.
// If that still fails, show a "!" badge on the icon for a few seconds.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ask = tabId => chrome.tabs.sendMessage(tabId, { type: 'relay-open' });

async function openRelay(tab) {
  try { await ask(tab.id); return; } catch (e) { /* no listener yet */ }
  if (!/\/admin\//i.test(tab.url || '')) throw new Error('not an admin page');
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['vendor/xlsx.full.min.js', 'content.js'] });
  for (let i = 0; i < 10; i++) {
    await sleep(200);
    try { await ask(tab.id); return; } catch (e) { /* content script still starting */ }
  }
  throw new Error('content script did not respond');
}

chrome.action.onClicked.addListener(async tab => {
  try {
    await openRelay(tab);
    chrome.action.setBadgeText({ tabId: tab.id, text: '' });
  } catch (e) {
    chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#b3261e' });
    chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
    chrome.action.setTitle({ tabId: tab.id, title: 'Open a CivicPlus admin page (/Admin/...) and refresh it, then click again. (' + e.message + ')' });
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId: tab.id, text: '' });
      chrome.action.setTitle({ tabId: tab.id, title: 'WebCentral Relay - Bulk Tools' });
    }, 5000);
  }
});
