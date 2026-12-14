'use strict';

const fs = require('fs');
const path = require('path');
const {
  loadTreksData,
  getServerCard,
  getHomepageMarkdown,
  getAdiKailashMarkdown,
  getDarmaValleyMarkdown,
  getKhaliyaTopMarkdown,
} = require('../lib/agent-ready');

const ROOT_DIR = path.resolve(__dirname, '..');

function syncAgentAssets() {
  const treksData = loadTreksData(ROOT_DIR);

  const serverCardPath = path.join(ROOT_DIR, '.well-known', 'mcp', 'server-card.json');
  fs.mkdirSync(path.dirname(serverCardPath), { recursive: true });
  fs.writeFileSync(serverCardPath, `${JSON.stringify(getServerCard(), null, 2)}\n`, 'utf8');

  const markdownSnapshotPath = path.join(ROOT_DIR, 'assets', 'agent', 'home-markdown.txt');
  fs.mkdirSync(path.dirname(markdownSnapshotPath), { recursive: true });
  fs.writeFileSync(markdownSnapshotPath, getHomepageMarkdown(treksData), 'utf8');

  const adiKailashMdPath = path.join(ROOT_DIR, 'assets', 'agent', 'adi-kailash-markdown.txt');
  fs.writeFileSync(adiKailashMdPath, getAdiKailashMarkdown(treksData), 'utf8');

  const darmaValleyMdPath = path.join(ROOT_DIR, 'assets', 'agent', 'darma-valley-markdown.txt');
  fs.writeFileSync(darmaValleyMdPath, getDarmaValleyMarkdown(treksData), 'utf8');

  const khaliyaTopMdPath = path.join(ROOT_DIR, 'assets', 'agent', 'khaliya-top-markdown.txt');
  fs.writeFileSync(khaliyaTopMdPath, getKhaliyaTopMarkdown(treksData), 'utf8');

  const { htmlToBlogMarkdown } = require('../lib/agent-ready');
  const winterBlogHtmlPath = path.join(ROOT_DIR, 'blog', 'when-does-adi-kailash-yatra-2026-close-for-winter.html');
  let winterBlogMdPath = null;
  if (fs.existsSync(winterBlogHtmlPath)) {
    const winterHtml = fs.readFileSync(winterBlogHtmlPath, 'utf8');
    winterBlogMdPath = path.join(ROOT_DIR, 'assets', 'agent', 'blog-winter-closing-markdown.txt');
    fs.writeFileSync(
      winterBlogMdPath,
      htmlToBlogMarkdown(winterHtml, 'https://rudraanshyatra.com/blog/when-does-adi-kailash-yatra-2026-close-for-winter'),
      'utf8'
    );
  }

  return { serverCardPath, markdownSnapshotPath, adiKailashMdPath, darmaValleyMdPath, khaliyaTopMdPath, winterBlogMdPath };
}

if (require.main === module) {
  const { serverCardPath, markdownSnapshotPath, adiKailashMdPath, darmaValleyMdPath, khaliyaTopMdPath, winterBlogMdPath } = syncAgentAssets();
  console.log(`Generated ${path.relative(ROOT_DIR, serverCardPath)}`);
  console.log(`Generated ${path.relative(ROOT_DIR, markdownSnapshotPath)}`);
  console.log(`Generated ${path.relative(ROOT_DIR, adiKailashMdPath)}`);
  console.log(`Generated ${path.relative(ROOT_DIR, darmaValleyMdPath)}`);
  console.log(`Generated ${path.relative(ROOT_DIR, khaliyaTopMdPath)}`);
  if (winterBlogMdPath) console.log(`Generated ${path.relative(ROOT_DIR, winterBlogMdPath)}`);
}

module.exports = { syncAgentAssets };
