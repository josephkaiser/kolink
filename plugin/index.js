/**
 * KOLink plugin entry: one button, "KOLink", in the sidebar. Tap it on a note page and pick a KOReader
 * highlight; its words go on the page as a link that reopens KOReader at that passage (src/Picker.tsx).
 * @format
 */
import { AppRegistry, Image } from 'react-native';
import { PluginManager } from 'sn-plugin-lib';
import App from './App';
import { name as appName } from './app.json';
import { dispatch } from './src/bus';

const BTN = { pick: 101 };
const icon = img => Image.resolveAssetSource(img).uri;

AppRegistry.registerComponent(appName, () => App);

PluginManager.init();

// the sidebar's tool: pick a highlight to link onto this page
PluginManager.registerButton(1, ['NOTE'], {
  id: BTN.pick,
  name: 'KOLink',
  icon: icon(require('./assets/icon.png')),
  showType: 1,
});

PluginManager.registerConfigButton();

PluginManager.registerButtonListener({
  onButtonPress(event) {
    if (event.id === BTN.pick) {
      dispatch({ kind: 'pick' });
      PluginManager.showPluginView();
    }
  },
});