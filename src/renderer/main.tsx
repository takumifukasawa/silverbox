import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { applySilverboxTheme } from './ui/kit/theme';
import { installVendorTips } from './ui/kit/vendorTips';
import './styles/index.css';

// <html> is the one vernia-ui theme root; set once here, not in a React effect (StrictMode would
// run it twice and a portal mounted before the effect would miss it)
applySilverboxTheme(document.documentElement);

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('#root not found');

installVendorTips(rootEl);

createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
