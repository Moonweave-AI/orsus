/** Input command lines for both backends. */
import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { InputCommands } from '../src/input.ts'

const x = new InputCommands(resolveConfig(Config({ pointerGlideMs: 0 })))
const gliding = new InputCommands(resolveConfig(Config({ pointerGlideMs: 64, pointerGlideStepMs: 16 })))
const y = new InputCommands(resolveConfig(Config({ display: 'wayland', displayName: 'wayland-1' })))

describe('xdotool input', () => {
  it('clicks with held modifiers and a repeat count', () => {
    expect(x.click(10.4, 20.6, 'right', 2, ['control', 'command'])).toEqual([
      ['xdotool', 'keydown', 'ctrl', 'keydown', 'super', 'mousemove', '10', '21', 'click', '--repeat', '2', '--delay', '80', '3', 'keyup', 'ctrl', 'keyup', 'super'],
    ])
  })

  it('moves, types, and presses chords', () => {
    expect(x.hover(1, 2)).toEqual([['xdotool', 'mousemove', '1', '2']])
    expect(x.type('hi -x')).toEqual([['xdotool', 'type', '--delay', '8', '--', 'hi -x']])
    expect(x.key('s', ['control', 'shift', 'option'])).toEqual([['xdotool', 'key', '--', 'ctrl+shift+alt+s']])
  })

  it('scrolls with wheel buttons per axis and skips zero deltas', () => {
    expect(x.scroll(5, 6, 0, 3)).toEqual([['xdotool', 'mousemove', '5', '6'], ['xdotool', 'click', '--repeat', '3', '5']])
    expect(x.scroll(5, 6, -2, -1)).toEqual([['xdotool', 'mousemove', '5', '6'], ['xdotool', 'click', '--repeat', '1', '4'], ['xdotool', 'click', '--repeat', '2', '6']])
  })

  it('drags with the button held between two points', () => {
    expect(x.drag([1, 2], [3, 4], 'left', ['shift'])).toEqual([
      ['xdotool', 'keydown', 'shift', 'mousemove', '1', '2', 'mousedown', '1', 'mousemove', '3', '4', 'mouseup', '1', 'keyup', 'shift'],
    ])
  })

  it('refuses the fn modifier', () => {
    expect(() => x.key('a', ['fn'])).toThrow('fn modifier')
  })
})

describe('xdotool pointer glide', () => {
  it('moves through eased intermediate points with a pause after each before the final move', () => {
    expect(gliding.hover(100, 50, [0, 50])).toEqual([[
      'xdotool', 'mousemove', '15', '50', 'sleep', '0.016', 'mousemove', '50', '50', 'sleep', '0.016',
      'mousemove', '85', '50', 'sleep', '0.016', 'mousemove', '100', '50',
    ]])
  })

  it('glides before holding modifiers for a click and between the drag points with the button held', () => {
    expect(gliding.click(100, 50, 'left', 1, ['shift'], [0, 50])[0]?.slice(0, 22)).toEqual([
      'xdotool', 'mousemove', '15', '50', 'sleep', '0.016', 'mousemove', '50', '50', 'sleep', '0.016',
      'mousemove', '85', '50', 'sleep', '0.016', 'keydown', 'shift', 'mousemove', '100', '50', 'click',
    ])
    const drag = gliding.drag([0, 0], [0, 100], 'left', [])[0] ?? []
    expect(drag.slice(0, 5)).toEqual(['xdotool', 'mousemove', '0', '0', 'mousedown'])
    expect(drag.slice(6, 11)).toEqual(['mousemove', '0', '15', 'sleep', '0.016'])
    expect(drag.slice(-5)).toEqual(['mousemove', '0', '100', 'mouseup', '1'])
  })

  it('uses fewer points over short distances and jumps when the start is unknown, near, or gliding is off', () => {
    expect(gliding.hover(6, 0, [0, 0])).toEqual([['xdotool', 'mousemove', '1', '0', 'sleep', '0.016', 'mousemove', '4', '0', 'sleep', '0.016', 'mousemove', '6', '0']])
    expect(gliding.hover(6, 0)).toEqual([['xdotool', 'mousemove', '6', '0']])
    expect(gliding.hover(6, 0, [5, 1])).toEqual([['xdotool', 'mousemove', '6', '0']])
    expect(x.hover(600, 0, [0, 0])).toEqual([['xdotool', 'mousemove', '600', '0']])
  })
})

describe('ydotool input', () => {
  it('clicks with key-code modifiers around the click', () => {
    expect(y.click(3, 4, 'left', 1, ['shift'])).toEqual([
      ['ydotool', 'mousemove', '--absolute', '-x', '3', '-y', '4'], ['ydotool', 'key', '42:1'], ['ydotool', 'click', '0xC0'], ['ydotool', 'key', '42:0'],
    ])
  })

  it('types and presses chords by key code', () => {
    expect(y.type('a')).toEqual([['ydotool', 'type', '--key-delay', '8', '--', 'a']])
    expect(y.key('S', ['control'])).toEqual([['ydotool', 'key', '29:1', '31:1', '31:0', '29:0']])
    expect(y.key('Return', [])).toEqual([['ydotool', 'key', '28:1', '28:0']])
  })

  it('refuses keys without a code', () => {
    expect(() => y.key('XF86Foo', [])).toThrow('not supported by the ydotool backend')
  })

  it('jumps without gliding', () => {
    expect(new InputCommands(resolveConfig(Config({ display: 'wayland', displayName: 'wayland-1', pointerGlideMs: 200 }))).hover(1, 2, [400, 400]))
      .toEqual([['ydotool', 'mousemove', '--absolute', '-x', '1', '-y', '2']])
  })

  it('scrolls with the wheel and drags with button down and up', () => {
    expect(y.scroll(1, 2, 1, 3)).toEqual([['ydotool', 'mousemove', '--absolute', '-x', '1', '-y', '2'], ['ydotool', 'mousemove', '--wheel', '-x', '1', '-y', '-3']])
    expect(y.hover(1, 2)).toEqual([['ydotool', 'mousemove', '--absolute', '-x', '1', '-y', '2']])
    expect(y.drag([1, 2], [3, 4], 'left', ['shift']).filter(line => line[1] === 'key')).toEqual([['ydotool', 'key', '42:1'], ['ydotool', 'key', '42:0']])
    expect(y.drag([1, 2], [3, 4], 'middle', [])).toEqual([
      ['ydotool', 'mousemove', '--absolute', '-x', '1', '-y', '2'], ['ydotool', 'click', '0x42'],
      ['ydotool', 'mousemove', '--absolute', '-x', '3', '-y', '4'], ['ydotool', 'click', '0x82'],
    ])
  })
})
