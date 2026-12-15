import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const starter = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'container', 'build', 'Release', 'wrenmi-starter.exe');

export default async function windowsLayout(context) {
  if (context.electronPlatformName !== 'win32') return;
  const { editWindowsResources } = await import('app-builder-lib/out/util/resEdit.js');
  const { appOutDir, arch, outDir, packager } = context;
  const program = `${packager.appInfo.productFilename}.exe`;
  if (!existsSync(join(appOutDir, program))) throw new Error(`windows-layout: no ${program} in ${appOutDir}`);
  if (!existsSync(starter)) throw new Error(`windows-layout: no starter at ${starter}. Build it first: npm run build:addon`);

  const app = join(appOutDir, 'app');
  if (existsSync(app)) throw new Error(`windows-layout: ${app} already exists; the application itself has an item named app`);

  const { appInfo } = packager;
  const versions = {
    fileVersion: appInfo.shortVersion || appInfo.buildVersion,
    productVersion: appInfo.shortVersionWindows || appInfo.getVersionInWeirdWindowsForm(),
  };
  // Electron's own program names GitHub, Inc. as its company.
  await editWindowsResources({ file: join(appOutDir, program), versionStrings: { CompanyName: '' }, ...versions });
  // Windows' administrator prompt names this program.
  const keyHelper = `${appInfo.productName} Security Key`;
  await editWindowsResources({
    file: join(appOutDir, `${keyHelper}.exe`),
    versionStrings: { FileDescription: keyHelper, ProductName: appInfo.productName },
    iconPath: await packager.getIconPath(),
    ...versions,
  });

  const items = readdirSync(appOutDir);
  mkdirSync(app);
  for (const item of items) renameSync(join(appOutDir, item), join(app, item));

  const top = join(appOutDir, program);
  copyFileSync(starter, top);
  await packager.signAndEditResources(top, arch, outDir, 'starter');
}
