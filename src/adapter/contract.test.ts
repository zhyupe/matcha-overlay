import type { BatchListener, Value } from '@ffcafe/mojito-plugin-sdk'
import { pluginError } from '@ffcafe/mojito-plugin-sdk/errors'
import type { ViewBridge } from '@ffcafe/mojito-plugin-sdk/view'
import { afterEach, expect, it, vi } from 'vitest'
import type { MapLibrary } from './types'

const connectView = vi.hoisted(() => vi.fn())
vi.mock('@ffcafe/mojito-plugin-sdk/view', () => ({ connectView }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.clearAllMocks()
})
function fixture() {
  const listeners = new Map<string, BatchListener<Value>>()
  const disposers: ReturnType<typeof vi.fn>[] = []
  const originalFetch = vi.fn()
  vi.stubGlobal('window', {
    fetch: originalFetch,
    location: { protocol: 'mojito-plugin:', search: '' },
  })
  vi.stubGlobal('document', { documentElement: { dataset: {} } })
  const command = vi.fn(
    async (_channel: string, value: any): Promise<Value> => {
      switch (value.action) {
        case 'data.catalog':
          return {
            fishing: {
              fish: { 1: '客户端鱼' },
              tackle: {},
              places: {},
              placefish: {},
            },
            maps: {},
            treasures: {},
            worlds: {},
            submarineMap: {},
            submarineParts: {},
            submarineRanks: {},
          }
        case 'config.get':
          return 'true'
        case 'map.icon':
          return `mojito-plugin://runtime/icon/${value.id}`
        case 'map.image':
          return `mojito-plugin://runtime/map/${value.id}`
        case 'map.get':
          return { rowId: 1, id: 's1f1/00', marker: 1, sizeFactor: 100 }
        case 'map.markers':
          return [{ icon: 60561, x: 1, y: 2 }]
        case 'http':
          return {
            body: new Uint8Array([1]),
            status: 200,
            headers: { 'content-type': 'image/png' },
          }
        default:
          return null
      }
    },
  )
  const bridge = {
    identity: { kind: 'overlay' },
    command,
    snapshot: vi.fn(async () => ({
      language: 'ja',
      version: '2',
      sequence: 1,
      events: [
        { sequence: 1, type: 'Gearset', content: { slot: 1 }, timestamp: 123 },
      ],
    })),
    subscribe(channel: string, listener: BatchListener<Value>) {
      listeners.set(channel, listener)
      const dispose = vi.fn()
      disposers.push(dispose)
      return {
        ready: Promise.resolve(),
        closed: new Promise(() => {}),
        dispose,
      }
    },
  } as unknown as ViewBridge
  connectView.mockResolvedValue(bridge)
  const emit = async (channel: string, items: Value[]) =>
    listeners.get(channel)?.({ items } as never)
  return { bridge, command, originalFetch, disposers, emit }
}
it('provides state, storage, events, speech and authorized images through the Mojito interface', async () => {
  const f = fixture()
  const { adapter } = await import('./index')
  expect(connectView).not.toHaveBeenCalled()
  await adapter.prepare()
  expect(adapter.name).toBe('Mojito')
  expect(adapter.storage.getItem('config:app-minified')).toBe('true')
  const changed = vi.fn(),
    unsubscribe = adapter.storage.subscribe('config:app-minified', changed)
  await f.emit('matcha.config', [
    { key: 'overlay.config:app-minified', value: 'false' },
  ])
  expect(changed).toHaveBeenCalledWith('false')
  expect(adapter.storage.getItem('config:app-minified')).toBe('false')
  adapter.storage.setItem('config:app-minified', 'true')
  await Promise.resolve()
  await Promise.resolve()
  expect(f.command).toHaveBeenCalledWith(
    'matcha.command',
    { action: 'config.set', key: 'overlay.config:app-minified', value: 'true' },
    expect.anything(),
  )
  const receive = vi.fn(),
    stop = await adapter.subscribeEvents(receive)
  expect(receive).toHaveBeenCalledWith({
    time: new Date(123),
    type: 'Gearset',
    version: '透镜草',
    content: { slot: 1 },
  })
  expect(adapter.getState()).toMatchObject({
    language: 'ja',
    version: '2',
    status: 'connected',
  })
  await f.emit('matcha.status', [
    {
      mapDataGeneration: 2,
      session: {
        sessionId: 'test-replay',
        clock: { source: 'replay', generation: 2, now: 456, paused: true },
      },
    },
  ])
  expect(adapter.getState()).toMatchObject({
    mapGeneration: 2,
    clock: {
      sessionId: 'test-replay',
      source: 'replay',
      generation: 2,
      now: 456,
      paused: true,
    },
  })
  await adapter.speak('test')
  expect(f.command).toHaveBeenCalledWith(
    'matcha.command',
    { action: 'say', text: 'test' },
    expect.anything(),
  )
  const image = await adapter.resolveImage('https://example.test/image.png')
  expect(image.url.startsWith('blob:')).toBe(true)
  expect(await (await fetch(image.url)).arrayBuffer()).toEqual(
    new Uint8Array([1]).buffer,
  )
  image.dispose()
  await expect(fetch(image.url)).rejects.toThrow()
  expect((await adapter.resolveImage('data:image/png;base64,AA==')).url).toBe(
    'data:image/png;base64,AA==',
  )
  stop()
  unsubscribe()
  adapter.dispose()
  expect(window.fetch).toBe(f.originalFetch)
  for (const dispose of f.disposers) expect(dispose).toHaveBeenCalled()
  const before = receive.mock.calls.length
  await f.emit('matcha.events', [
    { sequence: 2, type: 'Gearset', content: null, timestamp: 200 },
  ])
  expect(receive).toHaveBeenCalledTimes(before)
})
it('keeps fishing data until the host confirms its targeted removal', async () => {
  const f = fixture()
  const { adapter } = await import('./mojito')
  await adapter.prepare()
  let finish!: (value: Value) => void
  f.command.mockImplementationOnce(
    () =>
      new Promise<Value>((resolve) => {
        finish = resolve
      }),
  )
  const pending = adapter.storage.removeItem('matcha-fishing-v1')
  expect(adapter.storage.getItem('matcha-fishing-v1')).toBe('true')
  await Promise.resolve()
  expect(f.command).toHaveBeenLastCalledWith(
    'matcha.command',
    { action: 'config.set', key: 'overlay.matcha-fishing-v1', value: null },
    expect.anything(),
  )
  finish(null)
  await pending
  expect(adapter.storage.getItem('matcha-fishing-v1')).toBeNull()
  expect(adapter.storage.getItem('config:app-minified')).toBe('true')
  adapter.dispose()
})

it('preserves fishing data on a rejected deletion and allows a retry', async () => {
  const f = fixture()
  const { adapter } = await import('./mojito')
  await adapter.prepare()
  f.command.mockRejectedValueOnce(new Error('permission_denied'))
  await expect(adapter.storage.removeItem('matcha-fishing-v1')).rejects.toThrow(
    'permission_denied',
  )
  expect(adapter.storage.getItem('matcha-fishing-v1')).toBe('true')
  await adapter.storage.removeItem('matcha-fishing-v1')
  expect(adapter.storage.getItem('matcha-fishing-v1')).toBeNull()
  expect(adapter.storage.getItem('config:app-minified')).toBe('true')
  adapter.dispose()
})

it('keeps map resolvers synchronous after async preparation and clears them on disposal', async () => {
  fixture()
  const { adapter } = await import('./mojito')
  await adapter.prepare()
  const library = {
    setDataProvider: vi.fn(),
    setMapUrlResolver: vi.fn(),
    setIconUrlResolver: vi.fn(),
  }
  const session = await adapter.createMapSession(
    library as unknown as MapLibrary,
  )
  const provider = library.setDataProvider.mock.calls[0][0]
  const mapUrl = library.setMapUrlResolver.mock.calls[0][0]
  const iconUrl = library.setIconUrlResolver.mock.calls[0][0]
  const map = await provider.getMap(1)
  await provider.getMapMarkers(map)
  await session.prepareIcons([123])
  expect(mapUrl('s1f1/00')).toBe('mojito-plugin://runtime/map/s1f1/00')
  expect(iconUrl(123)).toBe('mojito-plugin://runtime/icon/123')
  session.dispose()
  expect(library.setDataProvider).toHaveBeenLastCalledWith()
  expect(library.setMapUrlResolver).toHaveBeenLastCalledWith()
  expect(library.setIconUrlResolver).toHaveBeenLastCalledWith()
  await expect(provider.getMap(1)).rejects.toThrow('closed')
  adapter.dispose()
})
it('discards an initial snapshot arriving after adapter disposal', async () => {
  const f = fixture()
  let finish!: (value: Value) => void
  vi.mocked(f.bridge.snapshot).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const { adapter } = await import('./mojito')
  await adapter.prepare()
  const receive = vi.fn()
  const pending = adapter.subscribeEvents(receive)
  await Promise.resolve()
  await Promise.resolve()
  adapter.dispose()
  finish({ events: [], language: 'de' })
  await expect(pending).rejects.toThrow()
  expect(receive).not.toHaveBeenCalled()
  expect(adapter.getState().language).toBe('chs')
  expect(f.disposers.at(-1)).toHaveBeenCalled()
})

it('queries local item commands and uses client image URLs without a fetch', async () => {
  const f = fixture()
  const { adapter, queryItems } = await import('./mojito')
  await adapter.prepare()
  f.command.mockResolvedValueOnce([
    {
      id: 42,
      n: { chs: '本地装备' },
      i: 'mojito-plugin://runtime/icon/42',
      s: 2,
      a: 0,
      l: 740,
      local: true,
    },
  ] as never)
  expect(await queryItems([42])).toMatchObject([{ id: 42, local: true }])
  expect(f.command).toHaveBeenLastCalledWith(
    'matcha.command',
    { action: 'item.get', ids: [42] },
    expect.anything(),
  )
  const calls = f.command.mock.calls.length
  const image = await adapter.resolveImage('mojito-plugin://runtime/icon/42')
  expect(image.url).toBe('mojito-plugin://runtime/icon/42')
  image.dispose()
  expect(f.command).toHaveBeenCalledTimes(calls)
  expect(f.originalFetch).not.toHaveBeenCalled()
  adapter.dispose()
})

it('loads client catalogs before render, clears them on disposal and keeps ACT snapshots separate', async () => {
  const f = fixture()
  const { adapter } = await import('./index')
  const { FishingCatalog } = await import('../data/fishing')
  const { loadActCatalog } = await import('../data/catalog')
  await loadActCatalog()
  expect(FishingCatalog.fish[4776]).toBe('星里海带')
  await adapter.prepare()
  expect(FishingCatalog.fish).toEqual({ 1: '客户端鱼' })
  expect(f.command).toHaveBeenCalledWith(
    'matcha.command',
    { action: 'data.catalog' },
    expect.anything(),
  )
  adapter.dispose()
  expect(FishingCatalog.fish).toEqual({})
})

it('refreshes catalogs when client data changes and rejects late results after disposal', async () => {
  const f = fixture()
  const { adapter } = await import('./index')
  const { FishingCatalog } = await import('../data/fishing')
  await adapter.prepare()
  let finish!: (value: Value) => void
  f.command.mockImplementation(async (_channel, value) => {
    if (value.action === 'data.catalog')
      return new Promise<Value>((resolve) => {
        finish = resolve
      })
    return null
  })
  await f.emit('matcha.status', [{ mapDataGeneration: 42 }])
  expect(FishingCatalog.fish).toEqual({})
  adapter.dispose()
  finish({
    fishing: { fish: { 999: 'stale' }, tackle: {}, places: {}, placefish: {} },
    maps: {},
    treasures: {},
    worlds: {},
    submarineMap: {},
    submarineParts: {},
    submarineRanks: {},
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(FishingCatalog.fish).toEqual({})
})

it('keeps a cancelled old catalog request from overriding the new view status', async () => {
  const f = fixture()
  const { adapter } = await import('./mojito')
  await adapter.prepare()
  let cancelOld!: () => void
  f.command.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        cancelOld = () => reject(pluginError('cancelled'))
      }),
  )
  await f.emit('matcha.status', [{ mapDataGeneration: 42 }])
  await f.emit('matcha.status', [{ mapDataGeneration: 43 }])
  await vi.waitFor(() => expect(adapter.getState().status).toBe('connected'))
  cancelOld()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(adapter.getState()).toMatchObject({
    status: 'connected',
    mapGeneration: 43,
  })
  adapter.dispose()
})

it('retries client catalog loading if the current request crosses a source reset', async () => {
  const f = fixture()
  const { adapter } = await import('./mojito')
  const { FishingCatalog } = await import('../data/fishing')
  await adapter.prepare()
  f.command.mockClear()
  f.command.mockRejectedValueOnce(pluginError('cancelled'))
  await f.emit('matcha.status', [{ mapDataGeneration: 42 }])
  await vi.waitFor(() => expect(FishingCatalog.fish).toEqual({ 1: '客户端鱼' }))
  expect(f.command).toHaveBeenCalledTimes(2)
  expect(adapter.getState()).toMatchObject({
    status: 'connected',
    mapGeneration: 42,
  })
  adapter.dispose()
})

it('restores optional exploration states through the adapter and clears them on Reset and disposal', async () => {
  const f = fixture()
  const { adapter, setSourceStatus } = await import('./mojito')
  const { getExplorationState } = await import('./exploration')
  await adapter.prepare()
  const stop = await adapter.subscribeEvents(() => {})
  const context = {
    sessionId: 'synthetic',
    characterGeneration: 0,
    clockGeneration: 0,
    zoneEpoch: 1,
    catalogRevision: 1,
    territoryId: 732,
    clock: {
      now: 10000,
      base: 'packet-unix',
      generation: 0,
      source: 'replay',
      paused: true,
    },
  }
  const content = {
    context,
    status: 'no-target',
    reason: null,
    target: null,
    player: null,
    guidance: null,
  }
  await f.emit('matcha.events', [
    { sequence: 2, type: 'NavigationState', content, timestamp: 10000 },
  ])
  expect(getExplorationState().navigation).toEqual(content)
  await f.emit('matcha.status', [{ mapDataGeneration: 8 }])
  expect(getExplorationState().navigation).toEqual(content)
  setSourceStatus('error', 'Map image unavailable')
  expect(getExplorationState().navigation).toEqual(content)
  await f.emit('matcha.events', [
    { sequence: 3, type: 'Reset', content: null, timestamp: 10000 },
  ])
  expect(getExplorationState().navigation).toBeNull()
  await f.emit('matcha.events', [
    { sequence: 4, type: 'NavigationState', content, timestamp: 10000 },
  ])
  stop()
  adapter.dispose()
  expect(getExplorationState().navigation).toBeNull()
})

it('names the host 透镜草 in player-facing text', async () => {
  fixture()
  const { adapter, getSourceStatus } = await import('./mojito')
  await expect(adapter.resolveImage('x')).rejects.toThrow(
    '透镜草数据源尚未连接',
  )
  await adapter.prepare()
  const stop = await adapter.subscribeEvents(() => {})
  expect(getSourceStatus().message).toBe('透镜草已连接')
  stop()
  adapter.dispose()
})
