/** 文档范围：docs/、.agents/notes/、*.md、文档检查脚本；src/ 和 package.json 不在其中。check-quick.mjs 和 CI 的只改文档判断共用 */
export function isDocsFile(file) {
  if (file.startsWith('src/') || file === 'package.json') return false;
  return (
    file.startsWith('docs/')
    || file.startsWith('.agents/notes/')
    || file.endsWith('.md')
    || /^scripts\/verify-[^/]*\.mjs$/.test(file)
    || file === 'scripts/gen-doc-catalog.mjs'
    || file === 'scripts/doc-budgets.manifest.json'
  );
}
