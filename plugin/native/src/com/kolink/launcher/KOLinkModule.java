package com.kolink.launcher;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.StrictMode;
import android.util.Log;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * KOLink's one native module. Two jobs:
 *  - a link server on 127.0.0.1 (Supernote only hands http links to Android, through the browser):
 *    a tap on a note-page link reaches here, and we ask KOReader to reopen at the passage;
 *  - plain file reads of KOReader's export files (Document/KOLink/), which the plugin's JS does
 *    through this module.
 */
public class KOLinkModule extends ReactContextBaseJavaModule {
    private static final String TAG = "KOLink";
    static final String KOREADER = "org.koreader.launcher";
    /** Where KOReader's export patch (2-kolink-export.lua) puts its files, and where we ask it to jump. */
    static final String EXPORT_DIR = "/storage/emulated/0/Document/KOLink";
    private final Context ctx;
    /** Application context, kept statically: the link server thread outlives module instances. */
    private static volatile Context appCtx;

    public KOLinkModule(ReactApplicationContext c) {
        super(c);
        ctx = c.getApplicationContext();
        appCtx = ctx; // the server thread is static and outlives module instances
        ensureServer();
    }

    @Override
    public String getName() {
        return "KOLink";
    }

    // ------------------------------------------------------------ the link server
    // Supernote opens a note's URL link with Android (VIEW), but only http(s) URLs, which go to the
    // browser. So KOLink listens on the tablet itself: a link to http://127.0.0.1:PORT/open?path=…&xp=…
    // reaches here (through the browser), and KOLink asks KOReader to open at the passage.
    // The server is fully static and independent of this module instance's lifecycle (the host
    // destroys instances when the plugin view closes; a previous version died with the instance).
    static final int PORT = 47812; // Margin uses 47811, so the two plugins don't clash
    private static final Object SERVE_LOCK = new Object();
    private static boolean serving = false;
    private static CountDownLatch boundLatch = null;

    /** Starts the server once; safe to call from anywhere, any number of times. Restarts if the
     *  previous server died (e.g. the host tore down the classloader and took the thread with it). */
    private static void ensureServer() {
        synchronized (SERVE_LOCK) {
            if (serving && serverSocket != null && !serverSocket.isClosed()) {
                return;
            }
            serving = true;
            final Object gen = new Object(); // marks this server generation; see the thread's finally
            currentGen = gen;
            boundLatch = new CountDownLatch(1);
            Thread t = new Thread(new Runnable() {
                public void run() {
                    try {
                        runServer();
                    } finally {
                        synchronized (SERVE_LOCK) {
                            if (currentGen == gen) {
                                serving = false;
                            }
                        }
                    }
                }
            }, "kolink-links");
            t.setDaemon(true);
            t.start();
        }
    }

    private static volatile ServerSocket serverSocket;
    /** Identity of the current server generation, so a dying old thread can't clear `serving`. */
    private static volatile Object currentGen;

    /** Backoff between re-bind attempts: 100ms, 200ms, ... capped at 5s. The host closes the
     *  server socket when the plugin view opens or closes (observed on the Nomad: "Socket closed"
     *  on accept right at those moments), so the server re-binds itself instead of giving up.
     *  No timers: the thread sleeps only between failed binds, and blocks on accept() otherwise,
     *  so an idle tablet sees no wakeups (verified with /proc/<pid>/task/<tid>/schedstat). */
    private static final long BACKOFF_START_MS = 100;
    private static final long BACKOFF_MAX_MS = 5000;

    private static void runServer() {
        long backoffMs = BACKOFF_START_MS;
        while (true) {
            ServerSocket server = null;
            try {
                server = new ServerSocket(PORT, 8, InetAddress.getByName("127.0.0.1"));
                serverSocket = server;
                Log.i(TAG, "link server on 127.0.0.1:" + PORT);
                countDownBound();
                backoffMs = BACKOFF_START_MS; // reset after a successful bind
                serveConnections(server);
                // returned because the socket was closed under us: fall through and re-bind
            } catch (Throwable e) {
                Log.w(TAG, "link server unavailable (" + e + "), retrying in " + backoffMs + "ms");
                countDownBound(); // release waiters even though this attempt failed
            } finally {
                closeQuietly(server);
            }
            try {
                Thread.sleep(backoffMs);
            } catch (InterruptedException e) {
                return;
            }
            backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
        }
    }

    /** Accepts connections until the socket is closed under us (the host does this when the
     *  plugin view opens or closes), then returns so the caller can re-bind with backoff. */
    private static void serveConnections(ServerSocket server) {
        while (!server.isClosed()) {
            Socket s;
            try {
                s = server.accept();
            } catch (Throwable e) {
                Log.i(TAG, "link server socket closed, re-binding: " + e);
                return;
            }
            try {
                handle(s);
            } catch (Throwable e) {
                Log.e(TAG, "link request failed", e);
            } finally {
                closeQuietly(s);
            }
        }
    }

    private static void closeQuietly(java.io.Closeable c) {
        try {
            if (c != null) c.close();
        } catch (Throwable ignored) {
        }
    }

    private static void countDownBound() {
        synchronized (SERVE_LOCK) {
            if (boundLatch != null) {
                boundLatch.countDown();
            }
        }
    }

    /** Resolves the port once the link server is actually listening (0 if it failed to start). */
    @ReactMethod
    public void linkServer(Promise p) {
        ensureServer();
        final CountDownLatch latch = boundLatch;
        Thread t = new Thread(new Runnable() {
            public void run() {
                try {
                    if (latch != null) {
                        latch.await(5, TimeUnit.SECONDS);
                    }
                } catch (InterruptedException e) {
                    // fall through and report what we have
                }
                boolean alive;
                synchronized (SERVE_LOCK) {
                    alive = serving && serverSocket != null && !serverSocket.isClosed();
                }
                p.resolve(alive ? PORT : 0);
            }
        }, "kolink-port");
        t.setDaemon(true);
        t.start();
    }

    private static void handle(Socket s) throws Exception {
        s.setSoTimeout(5000);
        InputStream in = s.getInputStream();
        String requestLine = readLine(in);
        // Log every incoming request up front, before any parsing or opening, so that an empty
        // logcat genuinely means no request reached the server (rather than one that failed later).
        Log.i(TAG, "request from " + s.getRemoteSocketAddress() + ": " + requestLine);
        // read the headers (also so closing doesn't cause a TCP RST); a few say who's asking
        String hdr, fetchSite = "", fetchDest = "", origin = "", referer = "";
        int n = 0;
        while ((hdr = readLine(in)) != null && !hdr.isEmpty() && n++ < 32) {
            int c = hdr.indexOf(':');
            if (c < 0) continue;
            String k = hdr.substring(0, c).trim().toLowerCase(), v = hdr.substring(c + 1).trim();
            if (k.equals("sec-fetch-site")) fetchSite = v.toLowerCase();
            else if (k.equals("sec-fetch-dest")) fetchDest = v.toLowerCase();
            else if (k.equals("origin")) origin = v;
            else if (k.equals("referer")) referer = v;
        }
        Log.i(TAG, "headers: sec-fetch-site=" + fetchSite + " sec-fetch-dest=" + fetchDest
                + " origin=" + origin + " referer=" + referer);
        String[] parts = requestLine.trim().split(" ");
        String target = parts.length > 1 ? parts[1] : "/";
        String path = "", xp = "";
        int page = -1;
        int q = target.indexOf('?');
        if (q >= 0) {
            for (String kv : target.substring(q + 1).split("&")) {
                int eq = kv.indexOf('=');
                if (eq < 0) continue;
                String k = kv.substring(0, eq), v = URLDecoder.decode(kv.substring(eq + 1), "UTF-8");
                if (k.equals("path")) path = v;
                else if (k.equals("xp")) xp = v;
                else if (k.equals("page")) try { page = Integer.parseInt(v); } catch (NumberFormatException e) { /* none */ }
            }
        }
        path = movedBook(path);
        String msg;
        boolean book = path.startsWith("/storage/") && !path.contains("..") && isReadableBook(path);
        OutputStream out = s.getOutputStream();
        if (target.startsWith("/open") && fromWebPage(fetchSite, fetchDest, origin, referer)) {
            Log.w(TAG, "refused: asked for by a web page, not a tapped link");
            out.write(("HTTP/1.0 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .getBytes(StandardCharsets.UTF_8));
        } else if (target.startsWith("/open") && book) {
            try {
                open(path, xp, page);
                // Redirect instead of serving a page: einkbro keeps its task alive after the tab
                // closes and skips loading a URL that is already open in one of its tabs, so if the
                // tab ever sits on the link's own address, later taps just resume the stale tab and
                // no request reaches us. A 302 to /done means the tab never rests on the link's
                // address (verified on the Nomad: 10/10 taps worked at 3s intervals with this,
                // ~4/5 failed without it once a stale tab existed).
                out.write(("HTTP/1.0 302 Found\r\nLocation: /done\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .getBytes(StandardCharsets.UTF_8));
            } catch (Throwable e) {
                msg = "Couldn't open it: " + e.getMessage();
                writeResponse(out, msg);
            }
        } else if (target.startsWith("/done")) {
            msg = "<html><head><meta name=viewport content='width=device-width'></head>"
                    + "<body style='font:40px sans-serif;margin:80px'>Opening in KOReader…</body></html>";
            writeResponse(out, msg);
        } else {
            msg = "KOLink: nothing to open.";
            writeResponse(out, msg);
        }
        out.flush();
    }

    /** A link tapped on a note page reaches the browser from outside it: a page load of its own,
     *  with no page behind it. A web page that points at this address (a hidden image, a script, a
     *  redirect) shows itself in the headers browsers add: what it's for (an image, not a page),
     *  where it came from (another site) or the page that asked. Any of those: not ours. A header
     *  that isn't sent says nothing either way, so older browsers still work. */
    static boolean fromWebPage(String fetchSite, String fetchDest, String origin, String referer) {
        String self = "http://127.0.0.1:" + PORT;
        if (!fetchSite.isEmpty() && !fetchSite.equals("none") && !fetchSite.equals("same-origin")) return true;
        if (!fetchDest.isEmpty() && !fetchDest.equals("document")) return true;
        if (!origin.isEmpty() && !origin.equals(self)) return true;
        if (!referer.isEmpty() && !referer.startsWith(self + "/")) return true;
        return false;
    }

    private static void writeResponse(OutputStream out, String msg) throws Exception {
        byte[] b = msg.getBytes(StandardCharsets.UTF_8);
        out.write(("HTTP/1.0 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + b.length
                + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        out.write(b);
    }

    private static String readLine(InputStream in) throws Exception {
        StringBuilder b = new StringBuilder();
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') b.append((char) c);
        }
        return b.toString();
    }

    // ------------------------------------------------------------ KOReader
    @ReactMethod
    public void hasKOReader(Promise p) {
        try {
            ctx.getPackageManager().getPackageInfo(KOREADER, 0);
            p.resolve(true);
        } catch (PackageManager.NameNotFoundException e) {
            p.resolve(false);
        } catch (Throwable t) {
            p.resolve(false);
        }
    }

    /** File types KOReader can open that a note link may point at. */
    private static boolean isReadableBook(String path) {
        String n = path.toLowerCase();
        return n.matches(".*\\.(epub|pdf|mobi|azw|azw3|fb2|djvu|djv|cbz|cbr|txt|md|xhtml|htm|html|chm|zip)$");
    }

    /** The library on the Nomad (corpus-sync's folder; KOReader's home). */
    private static final String LIBRARY = "/storage/emulated/0/Document/Library";

    /** Where a linked book is now. Links written into notes keep the path the book had then; when the
     *  library moved (Dec 2026: Document/cs/ml/x.epub became Document/Library/ML/x.epub) the file is
     *  found again by its name under LIBRARY. Book names there are unique. Returns the path unchanged
     *  if it still exists or nothing of that name is found. */
    static String movedBook(String path) {
        if (path.isEmpty() || new File(path).exists()) return path;
        String name = new File(path).getName();
        String found = findByName(new File(LIBRARY), name, 3);
        if (found != null) Log.i(TAG, "moved book: " + path + " -> " + found);
        return found != null ? found : path;
    }

    private static String findByName(File dir, String name, int depth) {
        File here = new File(dir, name);
        if (here.isFile()) return here.getPath();
        if (depth == 0) return null;
        File[] subs = dir.listFiles();
        if (subs == null) return null;
        for (File d : subs) {
            if (d.isDirectory() && !d.getName().startsWith(".")) {
                String f = findByName(d, name, depth - 1);
                if (f != null) return f;
            }
        }
        return null;
    }

    private static void open(String path, String xpointer, int page) throws Exception {
        File book = new File(path);
        if (!book.isFile()) {
            throw new Exception("the book isn't on the tablet");
        }
        // Ask KOReader (through its export patch) to open at this passage: it reads Document/KOLink/goto.lua
        writeGoto(book, xpointer, page);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(Uri.fromFile(book), mimeFor(path));
        i.setPackage(KOREADER);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        // a file:// Uri leaving the app trips StrictMode on targetSdk >= 24; KOReader reads the path itself
        StrictMode.VmPolicy old = StrictMode.getVmPolicy();
        StrictMode.setVmPolicy(new StrictMode.VmPolicy.Builder().build());
        try {
            appCtx.startActivity(i);
        } finally {
            StrictMode.setVmPolicy(old);
        }
        Log.i(TAG, "opened " + path + " at " + xpointer + " page " + page);
    }

    private static String mimeFor(String path) {
        String n = path.toLowerCase();
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".epub")) return "application/epub+zip";
        if (n.endsWith(".mobi") || n.endsWith(".azw") || n.endsWith(".azw3")) return "application/x-mobipocket-ebook";
        if (n.endsWith(".fb2")) return "application/x-fictionbook+xml";
        if (n.endsWith(".djvu") || n.endsWith(".djv")) return "image/vnd.djvu";
        if (n.endsWith(".cbz") || n.endsWith(".cbr")) return "application/vnd.comicbook+zip";
        if (n.endsWith(".zip")) return "application/zip";
        if (n.endsWith(".chm")) return "application/vnd.ms-htmlhelp";
        return "*/*";
    }

    // ------------------------------------------------------------ KOReader's export files
    /** Reads a file on the tablet as text (KOReader's history.txt, index.txt, an export file). */
    @ReactMethod
    public void readFile(String path, Promise p) {
        try {
            File f = new File(path);
            if (!f.isFile()) {
                p.reject("missing", "No such file: " + path);
                return;
            }
            p.resolve(read(f));
        } catch (Throwable t) {
            p.reject("failed", String.valueOf(t.getMessage() != null ? t.getMessage() : t));
        }
    }

    /**
     * Leaves a jump request for KOReader: Document/KOLink/goto.lua, which the export patch reads when
     * the book opens (it then deletes the file, whether or not the jump worked). Carries the current
     * time so the patch can ignore requests that fire long after the tap.
     */
    private static void writeGoto(File book, String xpointer, int page) throws Exception {
        File dir = new File(EXPORT_DIR);
        if (!dir.isDirectory() && !dir.mkdirs()) {
            throw new Exception("Can't create " + EXPORT_DIR + " (is KOLink's KOReader patch installed?)");
        }
        StringBuilder b = new StringBuilder("return {\n  book = ");
        b.append(luaString(book.getAbsolutePath())).append(",\n");
        if (xpointer != null && !xpointer.isEmpty()) {
            b.append("  xp = ").append(luaString(xpointer)).append(",\n");
        }
        if (page >= 0) {
            b.append("  page = ").append(page + 1).append(",\n");
        }
        b.append("  time = ").append(System.currentTimeMillis() / 1000).append(",\n");
        b.append("}\n");
        File goto_file = new File(dir, "goto.lua");
        // Write atomically: KOReader reads this file the moment the book opens, and must never see
        // a half-written one (one 10-tap run logged "bad goto.lua" once; a temp+rename removes any
        // partial-read window entirely — rename is atomic within a filesystem).
        File tmp = new File(dir, "goto.lua.tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(b.toString().getBytes(StandardCharsets.UTF_8));
        }
        if (!tmp.renameTo(goto_file)) {
            throw new Exception("Can't install goto.lua (rename failed)");
        }
    }

    private static String luaString(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                default: b.append(c);
            }
        }
        return b.append('"').toString();
    }

    private static String read(File f) throws Exception {
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) f.length()];
            int n = 0;
            while (n < b.length) {
                int r = in.read(b, n, b.length - n);
                if (r < 0) break;
                n += r;
            }
            return new String(b, 0, n, StandardCharsets.UTF_8);
        }
    }
}