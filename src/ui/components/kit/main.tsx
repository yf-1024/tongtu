import { createRoot } from 'react-dom/client';
import '../index';
import './kit.css';
import { UiKit } from './UiKit';

createRoot(document.getElementById('kit')!).render(<UiKit />);
