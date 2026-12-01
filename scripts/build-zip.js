#!/usr/bin/env node
/* eslint-disable no-console */

const fs = require('fs');
const path = require('path');
// archiver v8 is ESM and no longer exports a callable factory; use the
// `ZipArchive` named export (`new ZipArchive(opts)`) instead of `archiver('zip', opts)`.
const { ZipArchive } = require('archiver');
const { execSync } = require('child_process');

const DEST_DIR = [
  {
    name: 'extension',
    dir: path.join(__dirname, '../dist/extension'),
  },
  {
    name: 'web',
    dir: path.join(__dirname, '../dist/web'),
  },
];
const DEST_ZIP_DIR = path.join(__dirname, '../dist-zip');

const extractExtensionData = () => {
  const extPackageJson = require('../package.json');

  return {
    name: extPackageJson.name,
    version: extPackageJson.version,
  };
};

const makeDestZipDirIfNotExists = () => {
  if (!fs.existsSync(DEST_ZIP_DIR)) {
    fs.mkdirSync(DEST_ZIP_DIR);
  }
};

const buildZip = (src, dist, zipFilename) => {
  console.info(`Building ${zipFilename}...`);

  const archive = new ZipArchive({ zlib: { level: 9 } });
  const stream = fs.createWriteStream(path.join(dist, zipFilename));

  return new Promise((resolve, reject) => {
    archive
      .directory(src, false)
      .on('error', (err) => reject(err))
      .pipe(stream);

    stream.on('close', () => resolve());
    archive.finalize();
  });
};

const buildCompositeZip = (entries, dist, zipFilename) => {
  console.info(`Building ${zipFilename}...`);

  const archive = new ZipArchive({ zlib: { level: 9 } });
  const stream = fs.createWriteStream(path.join(dist, zipFilename));

  return new Promise((resolve, reject) => {
    archive.on('error', (err) => reject(err)).pipe(stream);

    entries.forEach((entry) => {
      if (!fs.existsSync(entry.src)) return;
      if (entry.type === 'dir') {
        archive.directory(entry.src, entry.dest || false);
      } else if (entry.type === 'file') {
        archive.file(entry.src, { name: entry.dest || path.basename(entry.src) });
      }
    });

    stream.on('close', () => resolve());
    archive.finalize();
  });
};

const runReviewBuildIfNeeded = () => {
  try {
    const reviewDir = path.join(__dirname, '../artifacts/review');
    const hasDeps = fs.existsSync(path.join(reviewDir, 'dependencies.json'));
    const hasCommit = fs.existsSync(path.join(reviewDir, 'COMMIT_SHA.txt'));
    if (hasDeps && hasCommit) return; // already present
  } catch (_) {
    // ignore — fall through and regenerate review artifacts
  }
  console.info('Generating review artifacts...');
  execSync('npm run build:review:ff --silent', { stdio: 'inherit' });
};

const main = async () => {
  const { name, version } = extractExtensionData();

  makeDestZipDirIfNotExists();

  // Zip the release builds first — runReviewBuildIfNeeded() below rebuilds
  // dist/extension/firefox in place, so it must not run until these reads finish.
  await Promise.all(DEST_DIR.map((build) => {
    const zipFilename = `${name}-${build.name}-v${version}.zip`;
    return buildZip(build.dir, DEST_ZIP_DIR, zipFilename).then(() => console.info('OK'));
  }));

  // Build source + provenance bundle for review/release
  runReviewBuildIfNeeded();

  const sourceEntries = [
    // Code and config
    { type: 'dir', src: path.join(__dirname, '../src'), dest: 'src' },
    { type: 'dir', src: path.join(__dirname, '../public'), dest: 'public' },
    { type: 'dir', src: path.join(__dirname, '../config'), dest: 'config' },
    { type: 'dir', src: path.join(__dirname, '../scripts'), dest: 'scripts' },
    { type: 'dir', src: path.join(__dirname, '../plugins'), dest: 'plugins' },
    { type: 'dir', src: path.join(__dirname, '../docs'), dest: 'docs' },
    { type: 'dir', src: path.join(__dirname, '../tests'), dest: 'tests' },
    { type: 'file', src: path.join(__dirname, '../package.json'), dest: 'package.json' },
    { type: 'file', src: path.join(__dirname, '../package-lock.json'), dest: 'package-lock.json' },
    { type: 'file', src: path.join(__dirname, '../.nvmrc'), dest: '.nvmrc' },
    // Applied by `npm ci`, some change bundled code
    { type: 'dir', src: path.join(__dirname, '../patches'), dest: 'patches' },
    { type: 'dir', src: path.join(__dirname, '../build'), dest: 'build' },
    { type: 'file', src: path.join(__dirname, '../vite.config.mts'), dest: 'vite.config.mts' },
    { type: 'file', src: path.join(__dirname, '../vitest.config.ts'), dest: 'vitest.config.ts' },
    { type: 'file', src: path.join(__dirname, '../index.html'), dest: 'index.html' },
    { type: 'file', src: path.join(__dirname, '../tsconfig.json'), dest: 'tsconfig.json' },
    { type: 'file', src: path.join(__dirname, '../cypress.config.js'), dest: 'cypress.config.js' },
    { type: 'file', src: path.join(__dirname, '../capacitor.config.ts'), dest: 'capacitor.config.ts' },
    { type: 'file', src: path.join(__dirname, '../ionic.config.json'), dest: 'ionic.config.json' },
    { type: 'file', src: path.join(__dirname, '../README.md'), dest: 'README.md' },
    { type: 'file', src: path.join(__dirname, '../.env.production'), dest: '.env.production' },
    // Provenance artifacts
    { type: 'dir', src: path.join(__dirname, '../artifacts/review'), dest: 'artifacts/review' },
  ];

  const sourceZip = `${name}-source-with-provenance-v${version}.zip`;
  await buildCompositeZip(sourceEntries, DEST_ZIP_DIR, sourceZip).then(() => console.info('OK'));
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
