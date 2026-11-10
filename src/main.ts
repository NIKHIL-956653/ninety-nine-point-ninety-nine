import { Progress } from './app/Progress';
import { Router } from './app/Router';

/** Boot: the World Map, and from it every level. */

const board = document.querySelector<HTMLElement>('#board');
const screen = document.querySelector<HTMLElement>('#screen');
if (!board || !screen) throw new Error('index.html is missing #board or #screen');

new Router(board, screen, Progress.browser()).start();
