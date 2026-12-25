/** The browser's part library: the shared schema joined with Orsus renderers. */

import type { ComponentRenderer, Library } from '@openuidev/react-lang'
import { interfaceLibrary, type PartName } from '../schema.ts'
import { AreaChart, BarChart, LineChart, ShareChart } from './charts.tsx'
import { Calc, Checklist, SliderField, Table, TabSet } from './controls.tsx'
import { Check, Choice, DateField, Form, NumberField, TextField } from './fields.tsx'
import {
  ActionButton, Badge, Callout, Card, Grid, Heading, Link, List, Picture, Progress, Stack, Stat, Steps, Text,
} from './parts.tsx'

const RENDERERS: Record<PartName, ComponentRenderer> = {
  Stack, Grid, Card, Heading, Text, Stat, Table, BarChart, LineChart, AreaChart, ShareChart, Progress, Callout, Steps, Tabs: TabSet, List,
  Badge, Image: Picture, Link, Button: ActionButton, Form, TextField, NumberField, Select: Choice, Checkbox: Check,
  DateField, Slider: SliderField, Calc, Checklist,
}

/** The library every drawn block uses. It is built once, because the renderer keys its parser on it. */
export const library: Library = interfaceLibrary(name => RENDERERS[name])
