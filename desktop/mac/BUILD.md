# Putchi Team — Mac desktop app

Electron wrapper that opens https://sathishs24d.github.io/putchi-team./ (always the latest released version).

Build (any OS):

    npm i @electron/packager
    mkdir app && cp main.js preload.js package.json app/
    npx electron-packager app "Putchi Team" --platform=darwin --arch=arm64 --electron-version=33.2.1 \
      --icon=icon.icns --app-bundle-id=com.theputchi.team --extend-info=extra.plist --out=out
    (repeat with --arch=x64 for Intel Macs; zip with `zip -qry` to keep symlinks)

The app is not notarized. On first install run once in Terminal:

    xattr -cr "/Applications/Putchi Team.app" && codesign --force --deep -s - "/Applications/Putchi Team.app"
