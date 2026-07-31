import test from 'node:test'
import assert from 'node:assert/strict'
import { decideProactiveTurn } from '../src/main/companion/proactive-policy'

const MINUTE = 60_000

void test('proactive policy offers one greeting after three quiet seconds', () => {
  assert.equal(
    decideProactiveTurn({
      now: 4_000,
      localHour: 12,
      enabled: true,
      voiceEnabled: true,
      doNotDisturb: false,
      quietHoursStart: 23,
      quietHoursEnd: 8,
      busy: false,
      greeted: false,
      voiceEnabledAt: 1_000,
      lastActivityAt: 1_000,
      lastProactiveAt: 0,
      recentProactiveAt: [],
      silenceMinutes: 10,
    }).kind,
    'greeting',
  )
})

void test('proactive policy enforces silence, cooldown and hourly cap', () => {
  const base = {
    now: 70 * MINUTE,
    localHour: 12,
    enabled: true,
    voiceEnabled: true,
    doNotDisturb: false,
    quietHoursStart: 23,
    quietHoursEnd: 8,
    busy: false,
    greeted: true,
    voiceEnabledAt: 0,
    lastActivityAt: 50 * MINUTE,
    lastProactiveAt: 40 * MINUTE,
    recentProactiveAt: [5 * MINUTE, 40 * MINUTE],
    silenceMinutes: 10,
  }
  assert.equal(decideProactiveTurn(base).kind, 'topic')
  assert.equal(
    decideProactiveTurn({
      ...base,
      lastProactiveAt: 60 * MINUTE,
    }).kind,
    'none',
  )
  assert.equal(
    decideProactiveTurn({
      ...base,
      recentProactiveAt: [20 * MINUTE, 40 * MINUTE],
    }).kind,
    'none',
  )
  assert.equal(
    decideProactiveTurn({
      ...base,
      lastActivityAt: 65 * MINUTE,
    }).kind,
    'none',
  )
})

void test('proactive policy is suppressed by busy and quiet states', () => {
  const base = {
    now: 80 * MINUTE,
    localHour: 12,
    enabled: true,
    voiceEnabled: true,
    doNotDisturb: false,
    quietHoursStart: 23,
    quietHoursEnd: 8,
    busy: false,
    greeted: true,
    voiceEnabledAt: 0,
    lastActivityAt: 0,
    lastProactiveAt: 0,
    recentProactiveAt: [],
    silenceMinutes: 10,
  }
  assert.equal(
    decideProactiveTurn({ ...base, busy: true }).kind,
    'none',
  )
  assert.equal(
    decideProactiveTurn({ ...base, doNotDisturb: true }).kind,
    'none',
  )
  assert.equal(
    decideProactiveTurn({ ...base, localHour: 23 }).kind,
    'none',
  )
  assert.equal(
    decideProactiveTurn({ ...base, localHour: 7 }).kind,
    'none',
  )
})
