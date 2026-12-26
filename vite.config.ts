import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { localGamesPlugin } from "./server/local-games-plugin";

export default defineConfig({
  base: "./",
  plugins: [
    preact(),
    localGamesPlugin(),
    viteStaticCopy({
      targets: [
        {
          src: "static/*",
          dest: "static",
        },
        {
          src: "node_modules/js-dos/dist/*",
          dest: "static/js-dos",
        },
        {
          src: "node_modules/js-dos/dist/wdosbox.js",
          dest: "static/js-dos",
          transform: (content) =>
            content
              .replace("gamepads[i]!==undefined", "Boolean(gamepads[i])")
              .replace(
                'if(Browser.pointerLock){if(event.type!="mousemove"&&"mozMovementX"in event){Browser.mouseMovementX=Browser.mouseMovementY=0}else{Browser.mouseMovementX=Browser.getMovementX(event);Browser.mouseMovementY=Browser.getMovementY(event)}if(typeof SDL!="undefined"){Browser.mouseX=SDL.mouseX+Browser.mouseMovementX;Browser.mouseY=SDL.mouseY+Browser.mouseMovementY}else{Browser.mouseX+=Browser.mouseMovementX;Browser.mouseY+=Browser.mouseMovementY}}',
                'if(Browser.pointerLock){var _cw=Module["canvas"].width||640,_ch=Module["canvas"].height||400;if(event.type!="mousemove"){Browser.mouseMovementX=Browser.mouseMovementY=0}else{var _s=window.__DOSBOX_MOUSE_SENS__||1;var _plY=_ch>=400?2:1;Browser._plRemX=(Browser._plRemX||0)+Browser.getMovementX(event)*_s;Browser._plRemY=(Browser._plRemY||0)+Browser.getMovementY(event)*_s*_plY;Browser.mouseMovementX=Math.trunc(Browser._plRemX);Browser.mouseMovementY=Math.trunc(Browser._plRemY);Browser._plRemX-=Browser.mouseMovementX;Browser._plRemY-=Browser.mouseMovementY}Browser.mouseX=Math.max(0,Math.min(_cw-1,(isFinite(Browser.mouseX)?Browser.mouseX:_cw/2)+Browser.mouseMovementX));Browser.mouseY=Math.max(0,Math.min(_ch-1,(isFinite(Browser.mouseY)?Browser.mouseY:_ch/2)+Browser.mouseMovementY))}',
              )
              .replace(
                "var x=event.pageX-(scrollX+rect.left);var y=event.pageY-(scrollY+rect.top);x=x*(cw/rect.width);y=y*(ch/rect.height);Browser.mouseMovementX=x-Browser.mouseX;Browser.mouseMovementY=y-Browser.mouseY;Browser.mouseX=x;Browser.mouseY=y",
                'var _rawX=(event.pageX-(scrollX+rect.left))*(cw/rect.width);var _rawY=(event.pageY-(scrollY+rect.top))*(ch/rect.height);var _ys=window.__DOSBOX_MOUSE_Y_SCALE__||1;var x=Math.max(0,Math.min(cw-1,Math.round(_rawX)));var y=Math.max(0,Math.min(ch-1,Math.round(_rawY*_ys)));var _s=window.__DOSBOX_MOUSE_SENS__||1;if(event.type==="mousemove"){var _dx=(Browser._lastRawX===undefined?0:_rawX-Browser._lastRawX)*_s;var _dy=(Browser._lastRawY===undefined?0:_rawY-Browser._lastRawY)*_s;Browser._lastRawX=_rawX;Browser._lastRawY=_rawY;Browser._remX=(Browser._remX||0)+_dx;Browser._remY=(Browser._remY||0)+_dy;Browser.mouseMovementX=Math.trunc(Browser._remX);Browser.mouseMovementY=Math.trunc(Browser._remY);Browser._remX-=Browser.mouseMovementX;Browser._remY-=Browser.mouseMovementY}else{Browser._lastRawX=_rawX;Browser._lastRawY=_rawY;Browser.mouseMovementX=0;Browser.mouseMovementY=0}Browser.mouseX=x;Browser.mouseY=y',
              )
              .replace(
                'case"mouseout":for(var i=0;i<3;i++){',
                'case"mouseout":Browser._lastRawX=Browser._lastRawY=undefined;for(var i=0;i<3;i++){',
              )
              .replace(
                'case"touchstart":case"touchend":case"touchmove":{var touch=event.touch;if(!Browser.touches[touch.identifier])break;',
                'case"touchstart":case"touchend":case"touchmove":{if(Browser.pointerLock)return false;var touch=event.touch;if(!Browser.touches[touch.identifier])return false;',
              ),
        },
        {
          src: "node_modules/js-dos/dist/js-dos.js",
          dest: "static/js-dos",
          transform: (content) =>
            content
              .replace("pcspeaker=true", "pcspeaker=false")
              .replace("joysticktype=auto", "joysticktype=none")
              .replace("js-dos-cache (", "js-dos-cache-v8 ("),
        },
        {
          src: [
            "node_modules/emulators/dist/emulators.js",
            "node_modules/emulators/dist/wdosbox-x.js",
            "node_modules/emulators/dist/wdosbox-x.wasm",
          ],
          dest: "static/dosbox-x",
        },
      ],
    }),
  ],
  define: {
    APP_VERSION: JSON.stringify(process.env.npm_package_version),
  },
});
