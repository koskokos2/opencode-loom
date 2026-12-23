const isLowerTestFile = (name: string) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ||
  /_test\.(go|py|rs)$/.test(name) ||
  /^test_.*\.py$/.test(name) ||
  name.endsWith("_spec.rb") ||
  /(?:^|_)(?:test|spec)s?\.(?:java|kt|swift)$/.test(name)

export const isTestFile = (name: string) =>
  // In these languages only the capital tells UserTest from latest.
  /(?:Test|Spec)s?\.(?:java|kt|swift)$/.test(name) || isLowerTestFile(name.toLowerCase())

export const isTestPath = (path: string) =>
  isTestFile(path.split("/").pop() ?? path) || /(^|\/)__tests__\//.test(path.toLowerCase())
