import { h, render } from 'preact';
import { GameSession } from './app/game-session';
import { App } from './ui/App';
import './style.css';

const canvas = document.getElementById('renderCanvas') as HTMLCanvasElement;
const ui = document.getElementById('ui')!;
const session = new GameSession(canvas);

render(h(App, { session }), ui);
void session.boot();
