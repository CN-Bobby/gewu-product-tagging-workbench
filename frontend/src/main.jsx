import { createRoot } from 'react-dom/client';
import React from 'react';
import './workbenchStyles.js';
import { WorkbenchApp } from './WorkbenchApp';
createRoot(document.getElementById('root')).render(<WorkbenchApp />);
