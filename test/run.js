import { globSync } from 'node:fs'
import { relative } from 'node:path'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

const coverage = process.argv.includes('--coverage')
const coverageIncludeGlobs = ['server/**/*.js', 'shared/**/*.js', 'admin/src/**/*.js']
// The compiled admin entry is exercised in Chromium.
const coverageExcludeGlobs = ['admin/src/main.js']

run({
  globPatterns: ['test/*.test.js'],
  coverage,
  coverageIncludeGlobs,
  coverageExcludeGlobs,
  lineCoverage: 95,
  branchCoverage: 90,
  functionCoverage: 95,
})
  .on('test:fail', ({ todo }) => { if (!todo) process.exitCode = 1 })
  .on('test:coverage', ({ summary }) => {
    const covered = new Set(summary.files.map(({ path }) => relative(process.cwd(), path)))
    const missing = globSync(coverageIncludeGlobs, { exclude: coverageExcludeGlobs })
      .filter((file) => !covered.has(file))
    if (missing.length) {
      console.error(`No test coverage was collected for:\n${missing.join('\n')}`)
      process.exitCode = 1
    }
  })
  .compose(spec)
  .pipe(process.stdout)
