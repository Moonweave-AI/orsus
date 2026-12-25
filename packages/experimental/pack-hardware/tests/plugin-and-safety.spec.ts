import { Context } from '@moonweaveai/cordis'
import type { ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SkillRegistration } from '@moonweaveai/orsus-skill'
import { describe, expect, it } from 'vitest'
import * as PackHardware from '../src/index.ts'
import {
  Config,
  HARDWARE_DUTY_TEMPLATES,
  HARDWARE_ROLE_TEMPLATES,
  HARDWARE_SKILL_NAMES,
  classifyHardwareCall,
  hardwareVerificationEngineerCharter,
  resolveConfig,
} from '../src/index.ts'
import { loadBundledSkill } from '../src/skills.ts'

describe('hardware pack safety classifier, configuration, templates, and Cordis plugin', () => {
  const settings = resolveConfig(Config({}))

  it('classifies virtual simulators as routine and physical flashing as hardware-flash', () => {
    const virtualCommands = [
      'qemu-system-arm -M lm3s6965evb -nographic -kernel build/app.elf',
      'renode --console --disable-xwt board.resc',
      'verilator --binary --trace top.sv tb.sv',
      'iverilog -o sim.vvp top.v tb.v && vvp sim.vvp',
      'yosys -p "read_verilog top.v; synth"',
      'ngspice -b rc.cir -r rc.raw',
      'xyce -r rc.raw rc.cir',
      'kicad-cli pcb drc --format json board.kicad_pcb',
      'west build -b qemu_cortex_m3 app/',
      'pio run -e native',
    ]
    for (const command of virtualCommands) {
      expect(classifyHardwareCall({ toolName: 'bash', input: { command } }, settings)).toEqual({
        kind: 'class',
        actionClass: 'write-domain',
      })
    }

    const flashCommands = [
      'openocd -f interface/stlink.cfg -f target/stm32f4x.cfg -c "program build/app.elf verify reset exit"',
      'esptool.py --port /dev/ttyUSB0 write_flash 0x1000 build/bootloader.bin',
      'dfu-util -a 0 -D firmware.bin',
      'stm32flash -w firmware.bin /dev/ttyUSB0',
      'west flash',
      'west build -b nucleo_f429zi && west flash',
      'pio run -e esp32dev -t upload',
      'platformio run --target upload',
      'probe-rs flash --chip STM32G431CBUx target/thumbv7em/release/fw',
    ]
    for (const command of flashCommands) {
      expect(classifyHardwareCall({ toolName: 'bash', input: { command } }, settings)).toEqual({
        kind: 'class',
        actionClass: 'hardware-flash',
      })
    }

    expect(classifyHardwareCall({ toolName: 'hardware_flash', input: { port: '/dev/ttyUSB0' } }, settings)).toEqual({
      kind: 'class',
      actionClass: 'hardware-flash',
    })
    expect(classifyHardwareCall({ toolName: 'waveform_measure_setup_hold', input: {} }, settings)).toEqual({
      kind: 'class',
      actionClass: 'read',
    })
    expect(classifyHardwareCall({ toolName: 'bash', input: { command: 'ls -la' } }, settings)).toBeUndefined()
  })

  it('rejects invalid configuration at load before registering anything', () => {
    expect(() =>
      resolveConfig(Config({ defaultWaveDromSamples: 256, maxWaveDromSamples: 64 })),
    ).toThrow(/PACK_HARDWARE_CONFIG|exceed/)
    expect(() => resolveConfig(Config({ flashCommandPatterns: ['[invalid-regex'] }))).toThrow(/valid regular expression/)
    expect(() => resolveConfig(Config({ registerHeaderGuardPrefix: '123-bad' }))).toThrow(/C identifier/)
  })

  it('builds role and duty templates with merge-deploy at L0 so flashing remains approval-gated', () => {
    expect(HARDWARE_ROLE_TEMPLATES).toHaveLength(1)
    expect(HARDWARE_DUTY_TEMPLATES).toHaveLength(2)
    const charter = hardwareVerificationEngineerCharter({
      presetId: 'hardware-default',
      personaPage: { spaceId: 'space-1', pageId: 'page-1' },
      scopes: [{ kind: 'project-object', id: 'proj-hw' }],
    })
    expect(charter.role?.title).toBe('hardware-verification-engineer')
    expect(charter.autonomy['merge-deploy']).toBe(0)
    expect(charter.autonomy['write-domain']).toBe(3)
    expect(charter.duties).toHaveLength(2)
  })

  it('mounts ctx.hardwarePack, registers autonomy classifier and bundled skills, and disposes cleanly', async () => {
    const ctx = new Context()
    const classifiers: ToolClassifier[] = []
    const skills: SkillRegistration[] = []

    ctx.provide('autonomy', {
      registerClassifier: (fn: ToolClassifier) => {
        classifiers.push(fn)
        return () => {
          const idx = classifiers.indexOf(fn)
          if (idx >= 0) classifiers.splice(idx, 1)
        }
      },
    } as Context['autonomy'])

    ctx.provide('skills', {
      register: (skill: SkillRegistration) => {
        skills.push(skill)
        return () => {
          const idx = skills.indexOf(skill)
          if (idx >= 0) skills.splice(idx, 1)
        }
      },
    } as Context['skills'])

    const fork = ctx.plugin(PackHardware, {})
    await fork.await()

    expect(ctx.hardwarePack).toBeDefined()
    expect(classifiers).toHaveLength(1)
    expect(skills.map(skill => skill.name)).toEqual([...HARDWARE_SKILL_NAMES])
    expect(classifiers[0]?.({
      toolName: 'bash',
      input: { command: 'west flash' },
      writeRoots: ['/workspace'],
      residentId: ResidentId('hw-1'),
    })).toEqual({
      kind: 'class',
      actionClass: 'hardware-flash',
    })

    await fork.dispose()
    expect(classifiers).toHaveLength(0)
    expect(skills).toHaveLength(0)
    await ctx.fiber.dispose()
  })
})

describe('a bundled skill file without front matter', () => {
  it('stops the load', () => {
    expect(() => loadBundledSkill(new URL(import.meta.url))).toThrow(/front matter|name, description/)
  })
})
