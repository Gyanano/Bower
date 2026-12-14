import { createPopupController } from "./lib/popup-controller.js";

const controller = createPopupController();
globalThis.__BOWER_POPUP_CONTROLLER__ = controller;
void controller.init();
