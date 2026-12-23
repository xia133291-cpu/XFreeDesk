const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 256,
    height: 256,
    show: false,
    frame: false,
    transparent: true,
    webPreferences: { offscreen: true },
  });

  const svgPath = path.join(__dirname, '..', 'assets', 'freedesk-logo.svg');
  const svgContent = fs.readFileSync(svgPath, 'utf-8');
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden;">${svgContent}</body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 200));
  const img = await win.capturePage();
  const outPng = path.join(__dirname, '..', 'assets', 'icon.png');
  fs.writeFileSync(outPng, img.toPNG());
  console.log('Generated icon.png:', outPng);
  app.quit();
});
