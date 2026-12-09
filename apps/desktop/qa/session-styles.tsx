import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../src/renderer/styles.css';
import '../src/renderer/session/session.css';
import '../src/renderer/ui/primitives.css';
import '../src/renderer/agentdesk-theme.css';
import './session-styles.css';
import { sceneFromSearch, SessionQaApp } from './session-core-qa.js';

declare global {
  interface Window {
    __astraSessionStylesRoot?: Root;
  }
}

const qaRoot = window.__astraSessionStylesRoot ?? createRoot(document.getElementById('root')!);
window.__astraSessionStylesRoot = qaRoot;
qaRoot.render(<SessionQaApp scene={sceneFromSearch(window.location.search)} />);
