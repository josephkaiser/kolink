const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

const config = {
    resolver: {
        useWatchman: !process.env.CI,
    },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);