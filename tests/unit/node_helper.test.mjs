import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const helperPath = fileURLToPath(new URL('../../node_helper.js', import.meta.url))
const helperSource = readFileSync(helperPath, 'utf8')

const loadNodeHelperDefinition = (globalValues = {}) => {
  const module = { exports: {} }
  const sandboxRequire = (specifier) => {
    if (specifier === 'node_helper') {
      return { create: definition => definition }
    }
    return require(specifier)
  }
  sandboxRequire.resolve = require.resolve
  sandboxRequire.cache = require.cache
  const sandbox = {
    module,
    exports: module.exports,
    process,
    console,
    global: globalValues,
    require: sandboxRequire,
  }

  vm.runInNewContext(helperSource, sandbox, { filename: helperPath })
  return module.exports
}

const createHelper = () => {
  const sent = []
  const definition = loadNodeHelperDefinition()
  const helper = {
    ...definition,
    functionConfigsByInstanceId: new Map([
      ['first', { eventTransformer: '() => "first"' }],
      ['second', { eventTransformer: '() => "second"' }],
    ]),
    anonymousFunctionConfigs: [
      { eventTransformer: '() => "anonymous-first"' },
      { eventTransformer: '() => "anonymous-second"' },
    ],
    anonymousRegistrationCount: 0,
    identifierFunctions: new Map(),
    variablePreamble: 'const shared = true',
    sendSocketNotification: (notification, payload) => sent.push({ notification, payload }),
  }

  return { helper, sent }
}

test('initializes callback state before loading config functions', () => {
  const definition = loadNodeHelperDefinition()
  let loadCalls = 0
  const helper = {
    ...definition,
    loadFunctionConfigs: () => loadCalls++,
  }

  helper.start()

  assert.equal(helper.functionConfigsByInstanceId.constructor.name, 'Map')
  assert.equal(helper.anonymousFunctionConfigs.length, 0)
  assert.equal(helper.anonymousRegistrationCount, 0)
  assert.equal(helper.variablePreamble, '')
  assert.equal(helper.identifierFunctions.constructor.name, 'Map')
  assert.equal(loadCalls, 1)
})

test('extracts variable declarations before the config object', () => {
  const configDirectory = mkdtempSync(join(tmpdir(), 'calendar-ext3-'))
  const configPath = join(configDirectory, 'config.js')
  const previousConfigFile = process.env.MM_CONFIG_FILE
  writeFileSync(configPath, `
    const sharedLabel = 'from preamble'
    let helper = { sharedLabel }
    const config = { modules: [] }
  `)
  process.env.MM_CONFIG_FILE = configPath

  const definition = loadNodeHelperDefinition({ root_path: configDirectory })

  try {
    assert.equal(
      definition.extractVariablePreamble(),
      `const sharedLabel = 'from preamble'\n    let helper = { sharedLabel }`,
    )
  }
  finally {
    if (previousConfigFile === undefined) delete process.env.MM_CONFIG_FILE
    else process.env.MM_CONFIG_FILE = previousConfigFile
    rmSync(configDirectory, { recursive: true, force: true })
  }
})

test('returns an empty preamble when config declaration is missing', () => {
  const configDirectory = mkdtempSync(join(tmpdir(), 'calendar-ext3-'))
  const configPath = join(configDirectory, 'config.js')
  const previousConfigFile = process.env.MM_CONFIG_FILE
  writeFileSync(configPath, 'module.exports = { modules: [] }')
  process.env.MM_CONFIG_FILE = configPath

  const definition = loadNodeHelperDefinition({ root_path: configDirectory })

  try {
    assert.equal(definition.extractVariablePreamble(), '')
  }
  finally {
    if (previousConfigFile === undefined) delete process.env.MM_CONFIG_FILE
    else process.env.MM_CONFIG_FILE = previousConfigFile
    rmSync(configDirectory, { recursive: true, force: true })
  }
})

test('returns an empty preamble when the config file is unreadable', () => {
  const previousConfigFile = process.env.MM_CONFIG_FILE
  const warnings = []
  const originalWarn = console.warn
  process.env.MM_CONFIG_FILE = 'missing-calendar-preamble.js'
  console.warn = (...args) => warnings.push(args.join(' '))
  const definition = loadNodeHelperDefinition({ root_path: '/missing' })

  try {
    assert.equal(definition.extractVariablePreamble(), '')
    assert.equal(warnings.length, 1)
  }
  finally {
    console.warn = originalWarn
    if (previousConfigFile === undefined) delete process.env.MM_CONFIG_FILE
    else process.env.MM_CONFIG_FILE = previousConfigFile
  }
})

test('ignores unreadable configs while keeping initialized state', () => {
  const previousConfigFile = process.env.MM_CONFIG_FILE
  process.env.MM_CONFIG_FILE = 'missing-calendar-config.js'
  const warnings = []
  const definition = loadNodeHelperDefinition()
  const helper = {
    ...definition,
    name: 'MMM-CalendarExt3',
    functionConfigsByInstanceId: new Map(),
    anonymousFunctionConfigs: [],
    extractVariablePreamble: () => '',
  }
  const originalWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))

  try {
    helper.loadFunctionConfigs()

    assert.equal(helper.functionConfigsByInstanceId.size, 0)
    assert.equal(helper.anonymousFunctionConfigs.length, 0)
    assert.equal(warnings.length, 1)
  }
  finally {
    console.warn = originalWarn
    if (previousConfigFile === undefined) delete process.env.MM_CONFIG_FILE
    else process.env.MM_CONFIG_FILE = previousConfigFile
  }
})

test('loads named and anonymous callback configs into separate collections', () => {
  const configDirectory = mkdtempSync(join(tmpdir(), 'calendar-ext3-'))
  const configPath = join(configDirectory, 'config.js')
  const previousConfigFile = process.env.MM_CONFIG_FILE
  writeFileSync(configPath, `
    module.exports = {
      modules: [
        {
          module: 'MMM-CalendarExt3',
          config: {
            instanceId: 'second',
            eventTransformer: event => ({ ...event, title: 'second' })
          }
        },
        {
          module: 'MMM-CalendarExt3',
          config: {
            eventFilter: event => event.title === 'anonymous'
          }
        },
        {
          module: 'calendar',
          config: {
            instanceId: 'ignored',
            eventTransformer: event => event
          }
        },
        {
          module: 'MMM-CalendarExt3'
        }
      ]
    }
  `)

  const definition = loadNodeHelperDefinition()
  const helper = {
    ...definition,
    name: 'MMM-CalendarExt3',
    functionConfigsByInstanceId: new Map(),
    anonymousFunctionConfigs: [],
    extractVariablePreamble: () => '',
  }
  process.env.MM_CONFIG_FILE = configPath

  try {
    helper.loadFunctionConfigs()

    assert.ok(helper.functionConfigsByInstanceId.has('second'))
    assert.match(helper.functionConfigsByInstanceId.get('second').eventTransformer, /title: 'second'/)
    assert.equal(helper.anonymousFunctionConfigs.length, 1)
    assert.match(helper.anonymousFunctionConfigs[0].eventFilter, /title === 'anonymous'/)
  }
  finally {
    if (previousConfigFile === undefined) delete process.env.MM_CONFIG_FILE
    else process.env.MM_CONFIG_FILE = previousConfigFile
    delete require.cache[require.resolve(configPath)]
    rmSync(configDirectory, { recursive: true, force: true })
  }
})

test('matches named instance functions regardless of registration order', () => {
  const { helper, sent } = createHelper()

  helper.socketNotificationReceived('CX3_REGISTER', {
    identifier: 'module_1',
    instanceId: 'second',
  })
  helper.socketNotificationReceived('CX3_REGISTER', {
    identifier: 'module_0',
    instanceId: 'first',
  })

  assert.deepEqual(sent.map(message => message.payload.functions), [
    { eventTransformer: '() => "second"' },
    { eventTransformer: '() => "first"' },
  ])
})

test('reuses functions for repeated registrations of the same identifier', () => {
  const { helper, sent } = createHelper()

  helper.socketNotificationReceived('CX3_REGISTER', {
    identifier: 'module_0',
    instanceId: 'first',
  })
  helper.socketNotificationReceived('CX3_REGISTER', {
    identifier: 'module_0',
    instanceId: 'second',
  })

  assert.equal(sent.length, 2)
  assert.deepEqual(sent[0].payload.functions, sent[1].payload.functions)
})

test('keeps ordered fallback for anonymous instances', () => {
  const { helper, sent } = createHelper()

  helper.socketNotificationReceived('CX3_REGISTER', {
    identifier: 'module_missing',
    instanceId: 'unknown',
  })
  helper.socketNotificationReceived('CX3_REGISTER', {
    identifier: 'module_0',
    instanceId: null,
  })
  helper.socketNotificationReceived('CX3_REGISTER', {
    identifier: 'module_1',
    instanceId: null,
  })

  assert.deepEqual(sent.map(message => JSON.stringify(message.payload.functions)), [
    '{}',
    '{"eventTransformer":"() => \\"anonymous-first\\""}',
    '{"eventTransformer":"() => \\"anonymous-second\\""}',
  ])
})
