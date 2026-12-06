import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isValidSkillId,
  listLocalSkills,
  loadEnabledLocalSkills,
  parseSkillMarkdown,
} from '../src/main/agent/skills'

async function createSkillsFixture() {
  const base = await mkdtemp(join(tmpdir(), 'furina-local-skills-'))
  const skillsRoot = join(base, 'skills')
  const outside = join(base, 'outside')
  await mkdir(skillsRoot, { recursive: true })
  await mkdir(outside, { recursive: true })
  return {
    base,
    skillsRoot,
    outside,
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

void test('parseSkillMarkdown parses double-quoted, single-quoted, unquoted, and block frontmatter', () => {
  const doubleQuoted = parseSkillMarkdown(
    '\uFEFF---\r\nname: "Code \\"Strict\\" Review"\r\ndescription: "Checks C# & TS diffs"\r\nextra: ignored\r\n---\r\n\r\nCheck every branch.\r\n---\r\nKeep horizontal rule in body.\r\n',
    'code-review',
  )
  assert.equal(doubleQuoted.name, 'Code "Strict" Review')
  assert.equal(doubleQuoted.description, 'Checks C# & TS diffs')
  assert.equal(doubleQuoted.body, 'Check every branch.\n---\nKeep horizontal rule in body.')

  const singleQuoted = parseSkillMarkdown(
    [
      '---',
      "name: 'Furina''s Checklist'",
      "description: 'Don''t skip edge cases'",
      '---',
      'Always verify invariants.',
    ].join('\n'),
    'checklist',
  )
  assert.equal(singleQuoted.name, "Furina's Checklist")
  assert.equal(singleQuoted.description, "Don't skip edge cases")
  assert.equal(singleQuoted.body, 'Always verify invariants.')

  const unquoted = parseSkillMarkdown(
    [
      '---',
      '# comment line',
      'name: Release Helper # trailing comment',
      'description: Helps ship C# packages # ignored note',
      '---',
      '',
      'Run checks before tagging.',
    ].join('\n'),
    'release-helper',
  )
  assert.equal(unquoted.name, 'Release Helper')
  assert.equal(unquoted.description, 'Helps ship C# packages')
  assert.equal(unquoted.body, 'Run checks before tagging.')

  const foldedBlock = parseSkillMarkdown(
    [
      '---',
      'name: triage',
      'description: >',
      '  First sentence',
      '  second sentence',
      '---',
      'Body line',
    ].join('\n'),
    'triage-id',
  )
  assert.equal(foldedBlock.name, 'triage')
  assert.equal(foldedBlock.description, 'First sentence second sentence')
  assert.equal(foldedBlock.body, 'Body line')
})

void test('parseSkillMarkdown falls back cleanly when frontmatter is missing, unclosed, or blank', () => {
  const plain = parseSkillMarkdown('\n# Direct Instructions\nBe concise.\n', 'plain-skill')
  assert.equal(plain.name, 'plain-skill')
  assert.equal(plain.description, '')
  assert.equal(plain.body, '# Direct Instructions\nBe concise.')

  const unclosed = parseSkillMarkdown('---\nname: nope\nStill markdown body', 'unclosed-skill')
  assert.equal(unclosed.name, 'unclosed-skill')
  assert.equal(unclosed.description, '')
  assert.equal(unclosed.body, '---\nname: nope\nStill markdown body')

  const blankName = parseSkillMarkdown('---\nname: ""\ndescription: Has desc\n---\nBody', 'fallback-id')
  assert.equal(blankName.name, 'fallback-id')
  assert.equal(blankName.description, 'Has desc')
  assert.equal(blankName.body, 'Body')
})

void test('listLocalSkills returns empty for missing root, sorts valid skills, skips invalid entries, and rejects escaping junctions', async () => {
  const fixture = await createSkillsFixture()
  try {
    // Missing root returns [] cleanly without throwing.
    assert.deepEqual(await listLocalSkills(join(fixture.base, 'does-not-exist')), [])

    // Valid skills (created out of alphabetical order to verify sorting).
    await mkdir(join(fixture.skillsRoot, 'zeta-skill'))
    await writeFile(
      join(fixture.skillsRoot, 'zeta-skill', 'SKILL.md'),
      '---\nname: Zeta Skill\ndescription: Last alphabetically\n---\nZeta body.',
      'utf8',
    )

    await mkdir(join(fixture.skillsRoot, 'alpha_1.0'))
    await writeFile(
      join(fixture.skillsRoot, 'alpha_1.0', 'SKILL.md'),
      '# Alpha without frontmatter\nAlpha body.',
      'utf8',
    )

    // Invalid directory names that must be skipped.
    await mkdir(join(fixture.skillsRoot, '.hidden-skill'))
    await writeFile(join(fixture.skillsRoot, '.hidden-skill', 'SKILL.md'), 'hidden', 'utf8')

    await mkdir(join(fixture.skillsRoot, 'has space'))
    await writeFile(join(fixture.skillsRoot, 'has space', 'SKILL.md'), 'space', 'utf8')

    await mkdir(join(fixture.skillsRoot, '-bad-prefix'))
    await writeFile(join(fixture.skillsRoot, '-bad-prefix', 'SKILL.md'), 'bad prefix', 'utf8')

    const tooLongId = `a${'b'.repeat(64)}`
    assert.equal(isValidSkillId(tooLongId), false)
    await mkdir(join(fixture.skillsRoot, tooLongId))
    await writeFile(join(fixture.skillsRoot, tooLongId, 'SKILL.md'), 'too long', 'utf8')

    // Top-level file (not a directory), directory without SKILL.md, directory with binary SKILL.md.
    await writeFile(join(fixture.skillsRoot, 'README.md'), 'not a skill dir', 'utf8')
    await mkdir(join(fixture.skillsRoot, 'no-skill-file'))
    await mkdir(join(fixture.skillsRoot, 'binary-nul'))
    await writeFile(
      join(fixture.skillsRoot, 'binary-nul', 'SKILL.md'),
      Buffer.from([0x68, 0x69, 0x00, 0x21]),
    )
    await mkdir(join(fixture.skillsRoot, 'binary-utf8'))
    await writeFile(
      join(fixture.skillsRoot, 'binary-utf8', 'SKILL.md'),
      Buffer.from([0xff, 0xfe, 0xfd]),
    )
    await mkdir(join(fixture.skillsRoot, 'skill-md-is-dir', 'SKILL.md'), { recursive: true })

    // Escaping directory junction pointing outside skillsRoot.
    const outsideSkillDir = join(fixture.outside, 'secret-skill')
    await mkdir(outsideSkillDir, { recursive: true })
    await writeFile(
      join(outsideSkillDir, 'SKILL.md'),
      '---\nname: Secret Outside\ndescription: Must never be loaded\n---\nTop secret.',
      'utf8',
    )
    await symlink(outsideSkillDir, join(fixture.skillsRoot, 'escape-junction'), 'junction')

    // Escaping SKILL.md file symlink (when platform permissions allow file symlinks).
    const fileLinkDir = join(fixture.skillsRoot, 'escape-file-link')
    await mkdir(fileLinkDir, { recursive: true })
    try {
      await symlink(join(outsideSkillDir, 'SKILL.md'), join(fileLinkDir, 'SKILL.md'), 'file')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    }

    const canonicalRoot = await realpath(fixture.skillsRoot)
    const listed = await listLocalSkills(fixture.skillsRoot)
    assert.deepEqual(listed, [
      {
        id: 'alpha_1.0',
        name: 'alpha_1.0',
        description: '',
        path: join(canonicalRoot, 'alpha_1.0', 'SKILL.md'),
      },
      {
        id: 'zeta-skill',
        name: 'Zeta Skill',
        description: 'Last alphabetically',
        path: join(canonicalRoot, 'zeta-skill', 'SKILL.md'),
      },
    ])
  } finally {
    await fixture.cleanup()
  }
})

void test('loadEnabledLocalSkills enforces strict opt-in, loads only selected valid skills, and formats prompt section', async () => {
  const fixture = await createSkillsFixture()
  try {
    await mkdir(join(fixture.skillsRoot, 'enabled-one'))
    await writeFile(
      join(fixture.skillsRoot, 'enabled-one', 'SKILL.md'),
      '---\nname: Review Helper\ndescription: Focuses on correctness\n---\nVerify all error paths.',
      'utf8',
    )

    await mkdir(join(fixture.skillsRoot, 'unselected-two'))
    await writeFile(
      join(fixture.skillsRoot, 'unselected-two', 'SKILL.md'),
      '---\nname: Unselected\ndescription: Should not load\n---\nNEVER_INCLUDE_THIS.',
      'utf8',
    )

    await mkdir(join(fixture.skillsRoot, 'no-desc'))
    await writeFile(
      join(fixture.skillsRoot, 'no-desc', 'SKILL.md'),
      'Plain instructions only.',
      'utf8',
    )

    const outsideSkill = join(fixture.outside, 'evil')
    await mkdir(outsideSkill, { recursive: true })
    await writeFile(join(outsideSkill, 'SKILL.md'), 'EVIL_OUTSIDE_SKILL', 'utf8')
    await symlink(outsideSkill, join(fixture.skillsRoot, 'escape-skill'), 'junction')

    // Empty opt-in list returns empty immediately without loading anything.
    const emptyResult = await loadEnabledLocalSkills(fixture.skillsRoot, [])
    assert.deepEqual(emptyResult, { skills: [], promptSection: '' })

    // Missing root with enabled IDs returns empty cleanly.
    const missingRootResult = await loadEnabledLocalSkills(
      join(fixture.base, 'missing-root'),
      ['enabled-one'],
    )
    assert.deepEqual(missingRootResult, { skills: [], promptSection: '' })

    // Load only enabled IDs; safely ignore unknown, traversal, escaping, and duplicate IDs.
    const loaded = await loadEnabledLocalSkills(fixture.skillsRoot, [
      '../outside/evil',
      'unknown-skill',
      'escape-skill',
      'enabled-one',
      'enabled-one',
      'no-desc',
    ])

    assert.equal(loaded.skills.length, 2)
    assert.equal(loaded.skills[0].id, 'enabled-one')
    assert.equal(loaded.skills[0].name, 'Review Helper')
    assert.equal(loaded.skills[0].description, 'Focuses on correctness')
    assert.equal(loaded.skills[0].body, 'Verify all error paths.')
    assert.equal(loaded.skills[0].truncated, false)

    assert.equal(loaded.skills[1].id, 'no-desc')
    assert.equal(loaded.skills[1].name, 'no-desc')
    assert.equal(loaded.skills[1].description, '')
    assert.equal(loaded.skills[1].body, 'Plain instructions only.')
    assert.equal(loaded.skills[1].truncated, false)

    assert.match(loaded.promptSection, /user-enabled/i)
    assert.match(loaded.promptSection, /cannot .*override host tool permissions/i)
    assert.match(loaded.promptSection, /workspace boundaries/i)
    assert.match(loaded.promptSection, /### Skill: Review Helper \(enabled-one\)/)
    assert.match(loaded.promptSection, /Description: Focuses on correctness/)
    assert.match(loaded.promptSection, /Verify all error paths\./)
    assert.match(loaded.promptSection, /### Skill: no-desc \(no-desc\)/)
    assert.doesNotMatch(loaded.promptSection, /NEVER_INCLUDE_THIS/)
    assert.doesNotMatch(loaded.promptSection, /EVIL_OUTSIDE_SKILL/)
  } finally {
    await fixture.cleanup()
  }
})

void test('loadEnabledLocalSkills enforces per-skill and total truncation budgets', async () => {
  const fixture = await createSkillsFixture()
  try {
    await mkdir(join(fixture.skillsRoot, 'first'))
    await writeFile(
      join(fixture.skillsRoot, 'first', 'SKILL.md'),
      `---\nname: First\ndescription: First skill\n---\n${'A'.repeat(120)}`,
      'utf8',
    )

    await mkdir(join(fixture.skillsRoot, 'second'))
    await writeFile(
      join(fixture.skillsRoot, 'second', 'SKILL.md'),
      `---\nname: Second\ndescription: Second skill\n---\n${'B'.repeat(120)}`,
      'utf8',
    )

    await mkdir(join(fixture.skillsRoot, 'third'))
    await writeFile(
      join(fixture.skillsRoot, 'third', 'SKILL.md'),
      `---\nname: Third\ndescription: Third skill\n---\n${'C'.repeat(120)}`,
      'utf8',
    )

    const loaded = await loadEnabledLocalSkills(
      fixture.skillsRoot,
      ['first', 'second', 'third'],
      { maxSkillChars: 50, maxTotalChars: 80 },
    )

    // First takes <= 50 chars (truncated), second takes <= remaining (~30 chars, truncated),
    // and third is skipped because total budget is exhausted.
    assert.equal(loaded.skills.length, 2)
    assert.equal(loaded.skills[0].id, 'first')
    assert.equal(loaded.skills[0].truncated, true)
    assert.ok(loaded.skills[0].body.length <= 50)
    assert.match(loaded.skills[0].body, /\[skill truncated\]$/)

    assert.equal(loaded.skills[1].id, 'second')
    assert.equal(loaded.skills[1].truncated, true)
    assert.ok(loaded.skills[1].body.length <= 50)

    const totalBodyChars = loaded.skills.reduce((sum, skill) => sum + skill.body.length, 0)
    assert.ok(totalBodyChars <= 80)
    assert.doesNotMatch(loaded.promptSection, /### Skill: Third/)

    // Tiny budget smaller than the truncation marker still stays strictly within limit.
    const tiny = await loadEnabledLocalSkills(fixture.skillsRoot, ['first'], {
      maxSkillChars: 8,
      maxTotalChars: 8,
    })
    assert.equal(tiny.skills.length, 1)
    assert.equal(tiny.skills[0].truncated, true)
    assert.equal(tiny.skills[0].body.length, 8)
  } finally {
    await fixture.cleanup()
  }
})
