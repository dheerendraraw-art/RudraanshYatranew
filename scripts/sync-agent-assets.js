'use strict';

const fs = require('fs');
const path = require('path');
const {
  loadTreksData,
  getServerCard,
  getHomepageMarkdown,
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

  return { serverCardPath, markdownSnapshotPath };
}

if (require.main === module) {
  const { serverCardPath, markdownSnapshotPath } = syncAgentAssets();
  console.log(`Generated ${path.relative(ROOT_DIR, serverCardPath)}`);
  console.log(`Generated ${path.relative(ROOT_DIR, markdownSnapshotPath)}`);
}

module.exports = { syncAgentAssets };
