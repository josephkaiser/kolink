#!/bin/bash
# Builds app.npk: KOLink's one native module (reading KOReader's files, opening books in KOReader),
# as a dex in a zip, which the plugin host loads with a DexClassLoader. Compiled against small stubs
# of the React Native classes it uses (the host provides the real ones), so no Gradle, NDK or RN build.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-$(brew --prefix)/share/android-commandlinetools}"
BT="$SDK/build-tools/34.0.0"
JAR="$SDK/platforms/android-30/android.jar"
export JAVA_HOME="${JAVA_HOME:-$(brew --prefix openjdk@17)/libexec/openjdk.jdk/Contents/Home}"
rm -rf out && mkdir -p out/stubs out/classes out/dex
# Compile in two steps and fail here on a javac error, instead of letting it surface later as a
# confusing d8 failure or shipping a stale npk.
"$JAVA_HOME/bin/javac" -nowarn -source 8 -target 8 -bootclasspath "$JAR" -d out/stubs $(find stubs -name '*.java')
"$JAVA_HOME/bin/javac" -nowarn -source 8 -target 8 -bootclasspath "$JAR" -cp out/stubs -d out/classes $(find src -name '*.java')
"$BT/d8" --min-api 27 --lib "$JAR" --classpath out/stubs --output out/dex $(find out/classes -name '*.class')
(cd out/dex && zip -q -X ../app.npk classes.dex)
echo "built $(pwd)/out/app.npk ($(wc -c < out/app.npk) bytes)"