const base = require('./base.config');

base.appId = 'com.vortexdq.studio.preview';
base.productName = 'VortexDQ Studio Preview';
base.extraMetadata.name = 'vortexdq-studio-preview';
base.win.extraFiles.push({
  from: 'scripts/debug-launcher.bat',
  to: 'VortexDQ Studio Preview Debug Mode.bat',
});
base.win.executableName = 'VortexDQ Studio Preview';

module.exports = base;
