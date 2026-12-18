/** @file Exercise the desktop command boundary without a network server. */
import type { Bridge } from "../entities/action";
import { mount } from "./window";

declare global {
  /** The test launcher exposes a single typed entry point. */
  interface Window {
    daymark: Bridge;
  }
}

void mount(window.daymark);
