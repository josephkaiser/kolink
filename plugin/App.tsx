/**
 * KOLink: the picker panel (src/Picker.tsx). A button press (see index.js) arrives through the bus;
 * the panel lists your recent books and their highlights, and writes the chosen one on the page.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { PluginManager } from 'sn-plugin-lib';
import { BUILD_STAMP } from './src/buildStamp';
import { subscribe } from './src/bus';
import Picker from './src/Picker';
import { ensureFilePermissions, hasKOReader } from './src/links';

export default function App(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [missing, setMissing] = useState(false);
  const [session, setSession] = useState(0); // bumped per "pick" so each opening gets a fresh Picker

  useEffect(
    () =>
      subscribe(job => {
        if (job.kind === 'pick') {
          console.log('KOLink build', BUILD_STAMP);
          hasKOReader().then(async ok => {
            if (ok) {
              await ensureFilePermissions();
            }
            setMissing(!ok);
            setSession(s => s + 1);
            setOpen(true);
          });
        }
      }),
    [],
  );

  const close = () => {
    setOpen(false);
    PluginManager.closePluginView();
  };

  if (!open) {
    return <View />;
  }
  if (missing) {
    return <Notice text="KOReader isn't installed on this tablet, so there's nothing to link to." onClose={close} />;
  }
  return <Picker key={session} onClose={close} />;
}

function Notice({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <View style={{ flex: 1, backgroundColor: '#fff', justifyContent: 'center', padding: 40 }}>
      <Text style={{ fontSize: 24, color: '#000', lineHeight: 34 }}>{text}</Text>
      <Pressable onPress={onClose} style={{ marginTop: 24 }}>
        <Text style={{ fontSize: 22, color: '#000', fontWeight: '600' }}>Close</Text>
      </Pressable>
    </View>
  );
}