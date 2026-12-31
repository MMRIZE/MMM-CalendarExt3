import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const modulePath = require.resolve('../../MMM-CalendarExt3.js')

const createTextOnlyNode = () => {
  let textContent = ''
  return {
    get textContent() { return textContent },
    set textContent(value) { textContent = value },
    get innerHTML() { return '' },
    set innerHTML(_value) { throw new Error('Untrusted content must use textContent') },
  }
}

const createElement = () => {
  const classes = new Set()
  const children = []

  return {
    children,
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      contains: name => classes.has(name),
    },
    dataset: {},
    style: { setProperty: () => {} },
    append: (...nodes) => children.push(...nodes),
    prepend: (...nodes) => children.unshift(...nodes),
    querySelectorAll: (selector) => {
      const matches = []
      const visit = (node) => {
        if (selector === '.cell' && node.classList.contains('cell')) matches.push(node)
        node.children.forEach(visit)
      }
      children.forEach(visit)
      return matches
    },
    innerHTML: '',
  }
}

const loadModuleDefinition = ({ mmConfig } = {}) => {
  delete require.cache[modulePath]

  let registered

  global.HTMLElement = class HTMLElement {}
  Object.defineProperty(global.HTMLElement.prototype, 'popover', { value: '' })
  global.config = mmConfig ?? { language: 'en' }
  global.Log = { warn: () => {}, error: () => {}, log: () => {} }
  global.Module = {
    register: (_name, definition) => {
      registered = definition
    },
  }

  require(modulePath)

  assert.ok(registered, 'Module should be registered')
  return registered
}

const createInstance = ({ mmConfig } = {}) => {
  const definition = loadModuleDefinition({ mmConfig })
  return {
    ...definition,
    identifier: 'TEST_INSTANCE',
    config: {},
    notifications: {},
    activeConfig: null,
    originalConfig: null,
    updateAnimate: () => {},
  }
}

test('uses default notifications fallback when options are missing', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })

  const options = instance.regularizeConfig({ ...instance.defaults })

  assert.equal(options.instanceId, 'TEST_INSTANCE')
  assert.equal(instance.notifications.eventNotification, 'CALENDAR_EVENTS')
  assert.equal(instance.notifications.weatherNotification, 'WEATHER_UPDATED')
})

test('uses legacy weekInfo when getWeekInfo is unavailable', () => {
  const originalLocale = Intl.Locale
  Intl.Locale = class {
    constructor() {
      this.weekInfo = { firstDay: 7, minimalDays: 1, weekend: [6, 7] }
    }
  }

  try {
    const instance = createInstance({ mmConfig: { language: 'en' } })
    const options = instance.regularizeConfig({ ...instance.defaults })

    assert.equal(options.firstDayOfWeek, 7)
    assert.equal(options.minimalDaysOfNewYear, 1)
    assert.deepEqual(options.weekends, [6, 0])
  }
  finally {
    Intl.Locale = originalLocale
  }
})

test('normalizes mode dependent indexes', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })

  const monthOptions = instance.regularizeConfig({
    ...instance.defaults,
    mode: 'month',
    weekIndex: 8,
    dayIndex: 4,
    monthIndex: 2,
  })

  assert.equal(monthOptions.weekIndex, 0)
  assert.equal(monthOptions.weeksInView, 6)
  assert.equal(monthOptions.dayIndex, 0)
  assert.equal(monthOptions.monthIndex, 2)

  const dayOptions = instance.regularizeConfig({
    ...instance.defaults,
    mode: 'day',
    dayIndex: 3,
    daysInView: 10,
  })

  assert.equal(dayOptions.dayIndex, 3)
  assert.equal(dayOptions.daysInView, 10)

  const invalidDayOptions = instance.regularizeConfig({
    ...instance.defaults,
    mode: 'day',
    daysInView: 0,
  })
  assert.equal(invalidDayOptions.daysInView, null)
})

test('normalizes dynamicWeekHeight to strict boolean', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })

  const enabled = instance.regularizeConfig({
    ...instance.defaults,
    dynamicWeekHeight: true,
  })
  assert.equal(enabled.dynamicWeekHeight, true)

  const disabled = instance.regularizeConfig({
    ...instance.defaults,
    dynamicWeekHeight: 'yes',
  })
  assert.equal(disabled.dynamicWeekHeight, false)
})

test('normalizes event layout', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })

  const twoLine = instance.regularizeConfig({
    ...instance.defaults,
    eventLayout: 'two-line',
  })
  assert.equal(twoLine.eventLayout, 'two-line')

  const invalid = instance.regularizeConfig({
    ...instance.defaults,
    eventLayout: 'wrapped',
  })
  assert.equal(invalid.eventLayout, 'single-line')
})

test('resolves event line limits', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })

  assert.equal(instance.getMaxEventLines(4, 6), 4)
  assert.equal(instance.getMaxEventLines(0, 6), 0)
  assert.equal(instance.getMaxEventLines([3, 6], 1), 6)
  assert.equal(instance.getMaxEventLines({ 0: 3, 6: 7 }, 6), 7)
  assert.equal(instance.getMaxEventLines({ 0: 3, 6: 7 }, 4), 3)
  assert.equal(instance.getMaxEventLines('invalid', 4), instance.defaults.maxEventLines)
})

test('packs overlapping week events into reusable rows', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  const boundary = [0, 100, 200, 300, 400, 500, 600, 700]
  const packed = instance.packWeekEvents([
    { id: 'multiday', startDate: -1, endDate: 301 },
    { id: 'overlap', startDate: 100, endDate: 200 },
    { id: 'separate', startDate: 400, endDate: 500 },
  ], boundary)

  assert.deepEqual(
    packed.map(({ event, startCol, endCol, assignedRow }) => ({
      id: event.id,
      startCol,
      endCol,
      assignedRow,
    })),
    [
      { id: 'multiday', startCol: 0, endCol: 3, assignedRow: 1 },
      { id: 'overlap', startCol: 1, endCol: 1, assignedRow: 2 },
      { id: 'separate', startCol: 4, endCol: 4, assignedRow: 1 },
    ],
  )

  const partialPacked = instance.packWeekEvents([
    { id: 'continued', startDate: 100, endDate: 1000 },
  ], [0, 100, 200, 300])
  assert.equal(partialPacked[0].endCol, 2)
})

test('applies and resets config via notifications', async () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  let animationCalls = 0
  instance.updateAnimate = () => {
    animationCalls++
  }
  instance._ready = true

  instance.activeConfig = instance.regularizeConfig({ ...instance.defaults, instanceId: 'A', mode: 'week', weekIndex: 0 })
  instance.originalConfig = { ...instance.activeConfig }

  instance.notificationReceived('CX3_SET_CONFIG', { instanceId: 'B', mode: 'day', dayIndex: 2 }, null)
  assert.equal(instance.activeConfig.mode, 'week')

  instance.notificationReceived('CX3_SET_CONFIG', { instanceId: 'A', mode: 'day', dayIndex: 2 }, null)
  assert.equal(instance.activeConfig.mode, 'day')
  assert.equal(instance.activeConfig.dayIndex, 2)

  instance.notificationReceived('CX3_RESET', { instanceId: 'A' }, null)
  await Promise.resolve()
  assert.equal(instance.activeConfig.mode, instance.originalConfig.mode)
  assert.equal(instance.activeConfig.weekIndex, instance.originalConfig.weekIndex)
  assert.equal(animationCalls, 1)
})

test('renders once for synchronous state changes after startup', async () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  let animationCalls = 0
  instance.updateAnimate = () => {
    animationCalls++
  }
  instance._ready = true
  instance.eventPool = new Map()
  instance.notifications = { eventNotification: 'CALENDAR_EVENTS', eventPayload: payload => payload }

  instance.notificationReceived('CALENDAR_EVENTS', [{ title: 'First' }], { identifier: 'CALENDAR_A' })
  instance.notificationReceived('CALENDAR_EVENTS', [{ title: 'Second' }], { identifier: 'CALENDAR_B' })

  assert.equal(animationCalls, 0)
  await Promise.resolve()

  assert.equal(animationCalls, 1)
  assert.deepEqual(instance.eventPool.get('CALENDAR_A'), [{ title: 'First' }])
  assert.deepEqual(instance.eventPool.get('CALENDAR_B'), [{ title: 'Second' }])
})

test('does not refresh before startup is ready', async () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  let animationCalls = 0
  instance.updateAnimate = () => {
    animationCalls++
  }
  instance.eventPool = new Map()
  instance.notifications = {
    eventNotification: 'CALENDAR_EVENTS',
    eventPayload: payload => payload,
  }

  instance.notificationReceived('CALENDAR_EVENTS', [], { identifier: 'CALENDAR_A' })
  await Promise.resolve()

  assert.equal(animationCalls, 0)
})

test('renders after valid weather updates', async () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  let animationCalls = 0
  instance.updateAnimate = () => {
    animationCalls++
  }
  instance._ready = true
  instance.activeConfig = instance.regularizeConfig({ ...instance.defaults, useWeather: true })
  instance.forecast = []
  instance.notifications.weatherNotification = 'WEATHER_UPDATED'
  instance.notifications.weatherPayload = payload => payload

  instance.notificationReceived('WEATHER_UPDATED', {
    locationName: 'Home',
    forecastArray: [{ date: '2026-07-31', weatherType: 'clear', maxTemperature: 25, minTemperature: 15 }],
  }, null)
  await Promise.resolve()

  assert.equal(animationCalls, 1)
  assert.equal(instance.forecast.length, 1)
  assert.equal(instance.forecast[0].weatherType, 'clear')
})

test('computes focus date by mode and referenceDate', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })

  const dayFocusDate = instance.getMoment({
    mode: 'day',
    referenceDate: '2026-01-15T12:00:00',
    dayIndex: 2,
    weekIndex: 0,
    monthIndex: 0,
  })
  assert.equal(dayFocusDate.getDate(), 17)

  const monthFocusDate = instance.getMoment({
    mode: 'month',
    referenceDate: '2026-01-15T12:00:00',
    dayIndex: 0,
    weekIndex: 0,
    monthIndex: 1,
  })
  assert.equal(monthFocusDate.getFullYear(), 2026)
  assert.equal(monthFocusDate.getMonth(), 1)
  assert.equal(monthFocusDate.getDate(), 1)

  const weekFocusDate = instance.getMoment({
    mode: 'week',
    referenceDate: '2026-01-15T12:00:00',
    dayIndex: 0,
    weekIndex: -1,
    monthIndex: 0,
  })
  assert.equal(weekFocusDate.getDate(), 8)
})

test('renders the configured date range', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  const getBeginOfWeek = (date, options) => new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - (date.getDay() - options.firstDayOfWeek + 7) % 7,
  )
  const getEndOfWeek = (date, options) => {
    const begin = getBeginOfWeek(date, options)
    return new Date(begin.getFullYear(), begin.getMonth(), begin.getDate() + 6, 23, 59, 59, 999)
  }

  instance.library = {
    loaded: true,
    isToday: () => false,
    isPastDay: () => false,
    isFutureDay: () => false,
    isThisMonth: () => false,
    isThisYear: () => false,
    getWeekNo: (date) => {
      const utcDate = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
      const day = utcDate.getUTCDay() || 7
      utcDate.setUTCDate(utcDate.getUTCDate() + 4 - day)
      const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1))
      return Math.ceil((((utcDate - yearStart) / 86_400_000) + 1) / 7)
    },
    renderEventAgenda: () => createElement(),
    prepareEvents: () => [],
    getBeginOfWeek,
    getEndOfWeek,
    displayLegend: () => {},
    regularizeEvents: () => [],
  }
  instance.forecast = []
  global.document = { createElement }

  try {
    const monthOptions = instance.regularizeConfig({
      ...instance.defaults,
      mode: 'month',
      referenceDate: '2026-01-15T12:00:00',
      monthIndex: 1,
      showHeader: false,
      locale: 'en-US',
    })
    const monthDom = instance.draw(createElement(), monthOptions)
    const monthCells = monthDom.querySelectorAll('.cell')
    const focusedCells = monthCells.filter(cell => cell.classList.contains('focusMonth'))

    assert.equal(focusedCells.length, 28)
    assert.ok(focusedCells.every((cell) => {
      const date = new Date(Number(cell.dataset.date))
      return date.getFullYear() === 2026 && date.getMonth() === 1
    }))

    const weekOptions = { ...monthOptions, mode: 'week', weeksInView: 1 }
    const weekDom = instance.draw(createElement(), weekOptions)
    assert.ok(weekDom.querySelectorAll('.cell').every(cell => !cell.classList.contains('focusMonth')))

    const dayOptions = {
      ...instance.defaults,
      mode: 'day',
      dayIndex: 0,
      daysInView: 10,
      referenceDate: '2026-01-15T12:00:00',
      showHeader: false,
      locale: 'en-US',
    }
    const dayDom = instance.draw(createElement(), dayOptions)
    const dayCells = dayDom.querySelectorAll('.cell')
    assert.equal(dayCells.length, 10)
    assert.equal(dayCells[0].dataset.date, new Date(2026, 0, 15).valueOf())
    assert.equal(dayCells.at(-1).dataset.date, new Date(2026, 0, 24).valueOf())
  }
  finally {
    delete global.document
  }
})

test('renders calendar event titles in day popovers as text', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  const title = createTextOnlyNode()
  const list = { innerHTML: '', append: () => {} }
  const container = {
    innerHTML: '',
    append: () => {},
    querySelector: selector => selector === '.header' ? { innerHTML: '' } : list,
  }
  const item = {
    style: { setProperty: () => {} },
    classList: { add: () => {} },
    querySelector: selector => selector === '.symbol' ? {} : selector === '.title' ? title : { innerHTML: '' },
  }
  const popover = {
    querySelector: (selector) => {
      if (selector === '.container') return container
      if (selector === 'template#CX3_T_EVENTLIST') return { content: { cloneNode: () => ({}) } }
      return { content: { firstElementChild: { cloneNode: () => item } } }
    },
  }

  instance.library = { renderSymbol: () => {} }
  instance.activatePopover = () => {}
  global.document = {
    getElementById: () => popover,
    importNode: node => node,
  }

  try {
    instance.dayPopover({ dataset: { date: '1767225600000' } }, [{
      title: '<img src=x onerror=alert(1)>',
      color: '#fff',
      fullDayEvent: false,
      startDate: 1767225600000,
      endDate: 1767229200000,
    }], { locale: 'en-US' })

    assert.equal(title.textContent, '<img src=x onerror=alert(1)>')
  }
  finally {
    delete global.document
  }
})

test('renders event criteria in detail popovers as text', () => {
  const instance = createInstance({ mmConfig: { language: 'en' } })
  const values = []
  let criterionCount = 0
  const criteria = {
    innerHTML: '',
    childNodes: [],
    append: node => criteria.childNodes.push(node),
  }
  const container = {
    innerHTML: '',
    append: () => {},
    querySelector: (selector) => {
      if (selector === '.symbol') return { append: () => {} }
      if (selector === '.title') return { append: () => {} }
      if (selector === '.header') {
        return { style: { setProperty: () => {} }, dataset: {} }
      }
      return criteria
    },
  }
  const criterionTemplate = {
    content: {
      firstElementChild: {
        cloneNode: () => {
          criterionCount++
          const value = criterionCount <= 3 ? createTextOnlyNode() : { innerHTML: '' }
          const node = {
            classList: { add: () => {} },
            querySelector: () => value,
          }
          values.push(value)
          return node
        },
      },
    },
  }
  const popover = {
    querySelector: (selector) => {
      if (selector === '.container') return container
      if (selector === 'template#CX3_T_EVENTDETAIL') return { content: { cloneNode: () => ({}) } }
      return criterionTemplate
    },
  }
  const cloneable = { cloneNode: () => ({}) }
  const eventDom = {
    dataset: {
      location: '<script>location</script>',
      description: '<b>description</b>',
      calendar: '<img src=x>',
      startDate: '1767225600000',
      endDate: '1767229200000',
      fullDayEvent: 'false',
    },
    style: { getPropertyValue: () => '' },
    querySelector: () => cloneable,
  }

  instance.activatePopover = () => {}
  global.document = {
    getElementById: () => popover,
    importNode: node => node,
  }

  try {
    instance.eventPopover(eventDom, { locale: 'en-US' })

    assert.deepEqual(values.slice(0, 3).map(value => value.textContent), [
      '<script>location</script>',
      '<b>description</b>',
      '<img src=x>',
    ])
  }
  finally {
    delete global.document
  }
})

test('getHeader returns explicit header and month fallback', () => {
  const instance = createInstance({ mmConfig: { language: 'en-US' } })

  instance.data = { header: 'Custom Header' }
  instance.activeConfig = instance.regularizeConfig({
    ...instance.defaults,
    mode: 'month',
    customHeader: false,
    referenceDate: '2026-02-15T10:00:00.000Z',
    locale: 'en-US',
  })

  assert.equal(instance.getHeader(), 'Custom Header')

  instance.data = { header: '   ' }
  const fallbackHeader = instance.getHeader()
  assert.equal(typeof fallbackHeader, 'string')
  assert.ok(fallbackHeader.length > 0)
})

test('getDom returns empty dom when module is not ready (_ready = false)', () => {
  // Regression test for: MM v2.36.0 calls getDom() before _functionsRestored resolves,
  // causing draw() to run with closure-less functions from MM's reviver.
  // Guard: !this._ready must prevent draw() from being called.
  let drawCalled = false

  const classList = { add: () => {} }
  const dom = {
    classList,
    style: { setProperty: () => {} },
    innerHTML: '',
  }

  global.document = {
    createElement: () => dom,
  }

  const instance = createInstance()
  instance.activeConfig = instance.regularizeConfig({ ...instance.defaults })
  instance._ready = false
  instance.library = { loaded: true }
  instance.draw = () => {
    drawCalled = true
    return dom
  }

  instance.getDom()

  assert.equal(drawCalled, false, 'draw() must not be called before module is ready')

  delete global.document
})

test('socketNotificationReceived restores all known config function keys including preProcessor', () => {
  // Contract test: every key that node_helper serializes must also be handled on the frontend.
  // If a key is added to node_helper but missing from configKeys here, the assertion fails.
  const allConfigKeys = ['preProcessor', 'eventTransformer', 'eventFilter', 'eventSorter', 'manipulateDateCell', 'customHeader']

  const moduleDef = loadModuleDefinition()
  const ctx = {
    identifier: 'TEST_INSTANCE',
    activeConfig: {},
    originalConfig: {},
    notifications: {},
    _ready: false,
    _functionsReady: () => {},
    updateDom: () => {},
  }

  const functions = {}
  for (const key of allConfigKeys) {
    functions[key] = `() => "${key}"`
  }

  moduleDef.socketNotificationReceived.call(ctx, 'CX3_FUNCTIONS_RESTORED', {
    identifier: 'TEST_INSTANCE',
    variablePreamble: '',
    functions,
  })

  for (const key of allConfigKeys) {
    assert.equal(typeof ctx.activeConfig[key], 'function', `${key} must be restored in activeConfig`)
    assert.equal(typeof ctx.originalConfig[key], 'function', `${key} must be restored in originalConfig`)
  }
})

test('socketNotificationReceived restores functions with injected closure variables', () => {
  const moduleDef = loadModuleDefinition()
  const ctx = {
    identifier: 'TEST_INSTANCE',
    activeConfig: {},
    originalConfig: {},
    notifications: {},
    _ready: false,
    _functionsReady: () => {},
    updateDom: () => {},
  }

  moduleDef.socketNotificationReceived.call(ctx, 'CX3_FUNCTIONS_RESTORED', {
    identifier: 'TEST_INSTANCE',
    variablePreamble: 'const sharedLabel = \'from preamble\'',
    functions: {
      eventTransformer: '(event) => ({ ...event, title: sharedLabel })',
    },
  })

  const transformed = ctx.activeConfig.eventTransformer({ title: 'original' })

  assert.equal(transformed.title, 'from preamble')
  assert.equal(ctx.originalConfig.eventTransformer({}).title, 'from preamble')
})
