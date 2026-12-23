const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '..', 'src', 'renderer');
const destDir = path.join(__dirname, '..', 'dist', 'renderer');

fs.mkdirSync(destDir, { recursive: true });

for (const file of fs.readdirSync(srcDir)) {
  if (file.endsWith('.html') || file.endsWith('.css')) {
    fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
  }
}

const lucideUmd = path.join(__dirname, '..', 'node_modules', 'lucide', 'dist', 'umd', 'lucide.min.js');
if (fs.existsSync(lucideUmd)) {
  fs.copyFileSync(lucideUmd, path.join(destDir, 'lucide.min.js'));
}

const brandSvg = path.join(__dirname, '..', 'assets', 'freedesk-logo.svg');
if (fs.existsSync(brandSvg)) {
  fs.copyFileSync(brandSvg, path.join(destDir, 'freedesk-logo.svg'));
}

const webSrcDir = path.join(__dirname, '..', 'src', 'website');
const webDestDir = path.join(__dirname, '..', 'dist', 'website');
if (fs.existsSync(webSrcDir)) {
  fs.mkdirSync(webDestDir, { recursive: true });
  const webHtml = path.join(webSrcDir, 'index.html');
  const webAdminHtml = path.join(webSrcDir, 'admin.html');
  const webCss = path.join(webSrcDir, 'styles.css');
  if (fs.existsSync(webHtml)) fs.copyFileSync(webHtml, path.join(webDestDir, 'index.html'));
  if (fs.existsSync(webAdminHtml)) fs.copyFileSync(webAdminHtml, path.join(webDestDir, 'admin.html'));
  if (fs.existsSync(webCss)) fs.copyFileSync(webCss, path.join(webDestDir, 'website.css'));
  if (fs.existsSync(lucideUmd)) fs.copyFileSync(lucideUmd, path.join(webDestDir, 'lucide.min.js'));
  if (fs.existsSync(brandSvg)) fs.copyFileSync(brandSvg, path.join(webDestDir, 'freedesk-logo.svg'));
}

console.log('Copied renderer & website assets to dist/');
