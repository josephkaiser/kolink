/**
 * KOLink's panel: pick a highlight to link. Books come from KOReader's reading history (newest first,
 * so the book you just read is usually one tap), then its highlights, newest first. Tapping one writes
 * the link on the note page and closes the panel. Black on white, no animation: it is e-ink.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { recentBooks, highlights, type HistoryEntry, type Highlight } from './koreader';
import { writeLink } from './links';
import { BUILD_STAMP } from './buildStamp';

type Screen =
  | { name: 'books'; books: HistoryEntry[] }
  | { name: 'highlights'; book: string; title: string; items: Highlight[] }
  | { name: 'error'; message: string };

export default function Picker({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>({ name: 'books', books: [] });
  // While fetching, the current screen stays visible: no placeholder replaces it, so the
  // highlights simply take over the book list in one redraw (and the empty-history message
  // can never flash before the data arrives). Only the very first load has nothing to show.
  const [busy, setBusy] = useState(true);

  const loadBooks = useCallback(() => {
    setBusy(true);
    recentBooks()
      .then(books => {
        setScreen({ name: 'books', books });
        setBusy(false);
      })
      .catch(e => {
        setScreen({ name: 'error', message: e?.message || String(e) });
        setBusy(false);
      });
  }, []);

  useEffect(loadBooks, [loadBooks]);

  const openBook = useCallback((book: string, title: string) => {
    if (busy) return;
    setBusy(true);
    highlights(book)
      .then(items => {
        setScreen({ name: 'highlights', book, title, items });
        setBusy(false);
      })
      .catch(e => {
        setScreen({ name: 'error', message: e?.message || String(e) });
        setBusy(false);
      });
  }, [busy]);

  const link = useCallback(
    async (book: string, title: string, h: Highlight) => {
      try {
        await writeLink(book, title, h);
        onClose();
      } catch (e: any) {
        setScreen({ name: 'error', message: e?.message || String(e) });
      }
    },
    [onClose],
  );

  if (busy && screen.name === 'books' && screen.books.length === 0) {
    // first load: nothing to show yet, so a plain "Loading…" instead of the empty-history message
    return (
      <Card title="KOLink" onClose={onClose}>
        <Text style={styles.body}>Loading…</Text>
      </Card>
    );
  }

  if (screen.name === 'error') {
    return (
      <Card title="KOLink" onClose={onClose}>
        <Text style={styles.body}>{screen.message}</Text>
        <View style={styles.row}>
          <Btn label="Try again" onPress={loadBooks} />
        </View>
      </Card>
    );
  }

  if (screen.name === 'books' && screen.books.length === 0) {
    return (
      <Card title="KOLink" onClose={onClose}>
        <Text style={styles.body}>
          No books with highlights found. If you use KOReader, its export patch must be installed
          once (it isn't part of this plugin): copy koreader-patches/2-kolink-export.lua into
          /storage/emulated/0/koreader/patches/ and restart KOReader. Updating KOLink never
          changes it.
        </Text>
      </Card>
    );
  }

  if (screen.name === 'books') {
    return (
      <Card title="KOLink · what did you read?" onClose={onClose}>
        <ScrollView style={styles.scroll}>
          {screen.books.map(b => (
            <Pressable key={b.file} style={styles.rowItem} onPress={() => openBook(b.file, b.title || '')}>
              <Text style={styles.itemText} numberOfLines={1}>
                {b.title || baseName(b.file)}
              </Text>
              <Text style={styles.meta}>{when(b.time)}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </Card>
    );
  }

  return (
    <Card
      title={`KOLink · ${baseName(screen.book)}`}
      onClose={onClose}
      headerLeft={<Btn label="‹ Books" onPress={loadBooks} />}
    >
      {screen.items.length === 0 ? (
        <Text style={styles.body}>No highlights in this book yet.</Text>
      ) : (
        <ScrollView style={styles.scroll}>
          {screen.items.map((h, i) => (
            <Pressable key={i} style={styles.rowItem} onPress={() => link(screen.book, screen.title, h)}>
              <Text style={styles.itemText} numberOfLines={2}>
                “{truncate(h.text, 80)}”
              </Text>
              <Text style={styles.meta}>
                {[h.chapter, h.page != null ? `p. ${h.page + 1}` : '', when(h.when)].filter(Boolean).join(' · ')}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </Card>
  );
}

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** Cut at a character (not surrogate half) boundary, preferring a word boundary. */
function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  let cut = chars.slice(0, max - 1).join('');
  const sp = cut.lastIndexOf(' ');
  if (sp > max / 2) cut = cut.slice(0, sp);
  return cut + '…';
}

const when = (t: number) => {
  if (!t) return '';
  const d = new Date(t * 1000);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? `today ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function Card({
  title,
  children,
  onClose,
  headerLeft,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  headerLeft?: React.ReactNode;
}) {
  return (
    <View style={styles.backdrop}>
      <Pressable style={styles.dismiss} onPress={onClose} />
      <View style={styles.card}>
        <View style={styles.header}>
          <View style={styles.titleRow}>
            {headerLeft ?? <Text style={styles.title}>{title}</Text>}
            {headerLeft ? <Text style={styles.title}>{title}</Text> : null}
            <Text style={styles.stamp}>{BUILD_STAMP}</Text>
          </View>
          <Pressable onPress={onClose} hitSlop={16}>
            <Text style={styles.close}>✕</Text>
          </Pressable>
        </View>
        {children}
      </View>
    </View>
  );
}

function Btn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.btn}>
      <Text style={styles.btnText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'transparent', justifyContent: 'flex-end' },
  dismiss: { flex: 1 },
  card: {
    maxHeight: '72%',
    margin: 24,
    padding: 24,
    backgroundColor: '#fff',
    borderColor: '#000',
    borderWidth: 3,
    borderRadius: 8,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 12 },
  title: { fontSize: 20, fontWeight: '700', color: '#000', flexShrink: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flexShrink: 1 },
  stamp: { fontSize: 12, color: '#555' },
  close: { fontSize: 26, color: '#000', paddingHorizontal: 8 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { fontSize: 22, lineHeight: 32, color: '#000' },
  meta: { fontSize: 16, color: '#555', marginTop: 4 },
  rowItem: { borderBottomWidth: 1, borderColor: '#000', paddingVertical: 14 },
  itemText: { fontSize: 22, lineHeight: 30, color: '#000' },
  row: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 16, gap: 12 },
  btn: { borderColor: '#000', borderWidth: 2, borderRadius: 6, paddingHorizontal: 18, paddingVertical: 10 },
  btnText: { fontSize: 20, color: '#000', fontWeight: '600' },
});