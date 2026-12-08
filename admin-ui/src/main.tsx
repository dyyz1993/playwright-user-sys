import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/App';
import '@/styles/index.css';

const root = document.getElementById('root');
if (!root) throw new Error('缺少挂载点 #root');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
);
