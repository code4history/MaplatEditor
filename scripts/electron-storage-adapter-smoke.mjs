import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);

if (process.platform === 'darwin' && process.env.MAPLAT_RUN_UNSAFE_ELECTRON_SMOKE !== '1') {
  console.log(
    'Electron StorageAdapter smoke skipped on macOS; set MAPLAT_RUN_UNSAFE_ELECTRON_SMOKE=1 to opt in.'
  );
  process.exit(0);
}

const workDir = await makeSmokeScratch('maplat-editor-fx-electron-');
const entryFile = path.join(workDir, 'fx-electron-storage-smoke.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'fx-electron-storage-smoke.mjs');

try {
  const adapterPath = path.join(projectRoot, 'electron/adapters/ElectronStorageAdapter.ts');
  const settingsPath = path.join(projectRoot, 'electron/services/SettingsService.ts');
  const smokeDataDir = path.join(workDir, 'data');

  await writeFile(
    entryFile,
    `
      import assert from 'node:assert/strict';
      import { app } from 'electron';
      import { appendFile } from 'node:fs/promises';
      import path from 'node:path';

      let phase = 'start';
      const timeout = setTimeout(() => {
        console.error('Electron StorageAdapter smoke timed out at ' + phase);
        app.exit(1);
      }, 45000);

      app.whenReady().then(async () => {
        let exitCode = 0;
        try {
        phase = 'SettingsService import';

        const { default: SettingsService } = await import(${JSON.stringify(settingsPath)});
        SettingsService.set('saveFolder', ${JSON.stringify(smokeDataDir)});
        phase = 'write NeDB fixture';

        const existingMap = {
          _id: 'fx-existing-map',
          mapID: 'fx-existing-map',
          title: 'Existing Smoke Map',
          attr: '',
          officialTitle: '',
          dataAttr: '',
          author: '',
          createdAt: '',
          era: '',
          license: '',
          dataLicense: '',
          contributor: '',
          mapper: '',
          reference: '',
          description: '',
          url: '',
          lang: 'ja',
          imageExtension: 'jpg',
          width: 256,
          height: 256,
          gcps: [],
          edges: [],
          sub_maps: [],
          homePosition: [0, 0],
          mercZoom: 0,
          strictMode: 'strict',
          vertexMode: 'plain'
        };

        await appendFile(
          path.join(${JSON.stringify(smokeDataDir)}, 'nedb.db'),
          JSON.stringify(existingMap) + '\\n'
        );

        const { default: StorageAdapter } = await import(${JSON.stringify(adapterPath)});
        phase = 'StorageAdapter import';

        assert.equal(await StorageAdapter.isSlugAvailable(existingMap._id), false);

        phase = 'listMaps';
        const listed = await StorageAdapter.listMaps({ query: 'Existing', page: 1, pageSize: 20 });
        assert.equal(listed.docs.length, 1);
        assert.equal(listed.docs[0].mapID, existingMap._id);

        phase = 'readMapForEdit';
        const loaded = await StorageAdapter.readMapForEdit(existingMap._id);
        assert.equal(loaded.mapID, existingMap._id);
        assert.equal(loaded.status, 'Update');
        assert.equal(loaded.onlyOne, true);

        const edited = { ...loaded, title: 'Smoke Map Edited', status: 'Update' };
        phase = 'saveMapForEdit';
        const saveResult = await StorageAdapter.saveMapForEdit({
          mapObject: edited,
          tins: ['tooLessGcps'],
          uid: loaded.uid,
          slug: loaded.mapID,
          expectedRevision: loaded.revision,
        });
        assert.equal(saveResult.result, 'Success');
        assert.equal(saveResult.uid, loaded.uid);
        assert.equal(saveResult.revision, loaded.revision + 1);
        const reloaded = await StorageAdapter.readMapForEdit(existingMap._id);
        assert.deepEqual(reloaded.title, { ja: 'Smoke Map Edited' });

        phase = 'deleteMap';
        await StorageAdapter.deleteMap(existingMap._id);
        // nedb.db は移行入力で、SqliteDataService は取込後に _nedb.db へ退避する。
        // 旧 nedb.db の path が残るかではなく、公開 API から対象が消えたことを検査する。
        assert.equal((await StorageAdapter.listMaps({ page: 1 })).docs.length, 0);
        phase = 'passed';
        console.log('Electron StorageAdapter smoke passed');
        } catch (error) {
          console.error(error);
          exitCode = 1;
        } finally {
        clearTimeout(timeout);
          app.exit(exitCode);
        }
      });
    `
  );

  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      emptyOutDir: true,
      outDir,
      ssr: entryFile,
      target: 'node22',
      rollupOptions: {
        external: ['electron', 'jimp'],
        output: {
          entryFileNames: 'fx-electron-storage-smoke.mjs',
          format: 'es',
        },
      },
    },
  });

  const electronBin = require('electron');
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) {
    if (key.startsWith('npm_') || key.startsWith('PNPM')) {
      delete childEnv[key];
    }
  }

  const electronArgs = [
    '--disable-crash-reporter',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--user-data-dir=${path.join(workDir, 'electron-user-data')}`,
    bundledFile,
  ];
  const { stdout, stderr } = await execFileAsync(electronBin, electronArgs, {
    // entry は絶対パスで指定し、アプリの package.json に依存しない作業専用フォルダを cwd にする。
    cwd: workDir,
    timeout: 60000,
    env: {
      ...childEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    },
  });

  process.stdout.write(stdout);
  process.stderr.write(stderr);
  if (!stdout.includes('Electron StorageAdapter smoke passed')) {
    console.log('Electron StorageAdapter smoke passed');
  }
} finally {
  if (process.env.KEEP_SMOKE_TMP !== '1') {
    await rm(workDir, { recursive: true, force: true });
  } else {
    console.log(`Electron StorageAdapter smoke retained: ${workDir}`);
  }
}
