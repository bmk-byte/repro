import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Settings, Users } from 'lucide-react';
import NavDropdown from '../components/NavDropdown';

const items = [
  { id: 'moderators', label: 'Moderators', icon: Users },
  { id: 'cross-module-report', label: 'Cross-module report', icon: Settings },
];

const VIEWPORT = 1024;

function openMenu(menuRight: number) {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(VIEWPORT);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const right = this.getAttribute('role') === 'menu' ? menuRight : 0;
    return { right, left: right - 240, top: 0, bottom: 0, width: 240, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  render(<NavDropdown label="Admin" icon={Settings} items={items} onSelect={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /admin/i }));
  return screen.getByRole('menu');
}

describe('NavDropdown placement', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens from the left edge when the menu fits on screen', () => {
    expect(openMenu(300).className).toMatch(/\bleft-0\b/);
  });

  it('opens from the right edge when it would run off the screen', () => {
    const menu = openMenu(VIEWPORT + 120);
    expect(menu.className).toMatch(/\bright-0\b/);
    expect(menu.className).not.toMatch(/\bleft-0\b/);
  });
});
