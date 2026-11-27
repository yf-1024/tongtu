// scripts/test-queue.mjs 给 vitest 加的报告器：把正在跑的测试文件和用例写进 TONGTU_TEST_QUEUE_PROGRESS 指向的文件，
// 测试超过持有时限被结束时，排队脚本读它打印卡在哪里。只记录，不输出。
// 用例开始的消息由工作进程成批发送，卡在同步死循环里时可能来不及发出，所以文件比用例可靠。
import fs from 'node:fs';
import path from 'node:path';

export default class TestQueueReporter {
  files = new Map();
  cases = new Map();
  progressFile = process.env.TONGTU_TEST_QUEUE_PROGRESS;

  onTestModuleStart(testModule) {
    this.files.set(testModule.moduleId, path.relative(process.cwd(), testModule.moduleId));
    this.save();
  }

  onTestModuleEnd(testModule) {
    this.files.delete(testModule.moduleId);
    this.save();
  }

  onTestCaseReady(testCase) {
    this.cases.set(testCase.id, `${path.relative(process.cwd(), testCase.module.moduleId)} > ${testCase.fullName}`);
    this.save();
  }

  onTestCaseResult(testCase) {
    this.cases.delete(testCase.id);
    this.save();
  }

  save() {
    if (!this.progressFile) return;
    fs.writeFileSync(this.progressFile, JSON.stringify({ files: [...this.files.values()], cases: [...this.cases.values()] }));
  }
}
