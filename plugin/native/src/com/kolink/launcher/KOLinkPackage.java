package com.kolink.launcher;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Listed in PluginConfig.json reactPackages; the host loads it from app.npk. */
public class KOLinkPackage implements ReactPackage {
    @Override
    public List<NativeModule> createNativeModules(ReactApplicationContext c) {
        List<NativeModule> l = new ArrayList<>();
        l.add(new KOLinkModule(c));
        return l;
    }

    @Override
    public List<ViewManager> createViewManagers(ReactApplicationContext c) {
        return Collections.emptyList();
    }
}