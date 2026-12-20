import { describe, expect, it } from 'vitest';
import {
  createRunnerAdapter,
  GitHubIssuesAdapter,
  mergeCtrfReports,
  parseGoTestJsonStream,
  parseJunitXmlToCtrf,
  parsePlaywrightJsonToCtrf,
  parsePytestJunitToCtrf,
  parseVitestJsonToCtrf,
  summarizeCtrfReport
} from './index.js';

describe('@tpa/adapters', () => {
  it('normalizes Go test -json, Vitest JSON, Playwright JSON, and JUnit XML to CTRF', () => {
    const goStream = [
      JSON.stringify({ Action: 'run', Package: 'example/pricing', Test: 'TestDiscount' }),
      JSON.stringify({ Action: 'pass', Package: 'example/pricing', Test: 'TestDiscount', Elapsed: 0.01 }),
      JSON.stringify({ Action: 'run', Package: 'example/httpapi', Test: 'TestCreateOrder' }),
      JSON.stringify({ Action: 'output', Package: 'example/httpapi', Test: 'TestCreateOrder', Output: 'handler_test.go:42: expected 201 got 500\n' }),
      JSON.stringify({ Action: 'fail', Package: 'example/httpapi', Test: 'TestCreateOrder', Elapsed: 0.05 })
    ].join('\n');

    const goReport = parseGoTestJsonStream(goStream, {
      id: 'go-backend',
      adapter: 'go-test',
      cwd: 'backend-go',
      layers: ['unit', 'integration']
    });
    expect(goReport.results.summary.passed).toBe(1);
    expect(goReport.results.summary.failed).toBe(1);

    const vitestReport = parseVitestJsonToCtrf(
      {
        startTime: 1000,
        testResults: [
          {
            name: '/repo/tests/contract/orders-openapi.test.ts',
            assertionResults: [{ fullName: 'POST /api/orders matches schema', status: 'passed', duration: 15 }]
          }
        ]
      },
      '/repo',
      { id: 'web', adapter: 'vitest', cwd: 'web', layers: ['unit', 'integration', 'contract'] }
    );
    expect(vitestReport.results.tests[0]?.layer).toBe('contract');

    const pwReport = parsePlaywrightJsonToCtrf({
      stats: { duration: 1200 },
      suites: [
        {
          title: 'Checkout',
          file: 'tests/e2e/checkout.spec.ts',
          specs: [
            {
              title: 'completes checkout',
              tests: [{ results: [{ status: 'passed', duration: 1100 }] }]
            }
          ]
        }
      ]
    });
    expect(pwReport.results.tests[0]?.layer).toBe('e2e');

    const junitReport = parseJunitXmlToCtrf(
      `<testsuite><testcase classname="unit.math" name="adds" time="0.01"/><testcase classname="unit.math" name="divides" time="0.02"><failure message="division by zero">at math.ts:10:2</failure></testcase></testsuite>`
    );
    expect(junitReport.results.summary.failed).toBe(1);

    const pytestReport = parsePytestJunitToCtrf(
      `<testsuites><testsuite name="pytest"><testcase classname="tests.unit.test_pricing" name="test_vip20_discount" time="0.005"/><testcase classname="tests.contract.test_orders_api" name="test_invalid_promo_400" time="0.04"><failure message="AssertionError: assert 500 == 400">tests/contract/test_orders_api.py:22: AssertionError</failure></testcase></testsuite></testsuites>`,
      { id: 'py-svc', adapter: 'pytest', cwd: '.', layers: ['unit', 'integration', 'contract'] }
    );
    expect(pytestReport.results.summary.passed).toBe(1);
    expect(pytestReport.results.summary.failed).toBe(1);
    expect(pytestReport.results.tests[0]?.layer).toBe('unit');
    expect(pytestReport.results.tests[1]?.layer).toBe('contract');
    expect(
      createRunnerAdapter({ id: 'py-svc', adapter: 'pytest', cwd: '.', layers: ['unit'] }).adapterName
    ).toBe('pytest');

    const merged = mergeCtrfReports([goReport, vitestReport, pwReport, junitReport, pytestReport]);
    const summary = summarizeCtrfReport(merged);
    expect(summary.total).toBe(8);
    expect(summary.failed).toBe(3);
    expect(summary.failureClusters).toHaveLength(3);
    expect(summary.byLayer.contract.passed).toBe(1);
    expect(summary.byLayer.contract.failed).toBe(1);
    expect(summary.byLayer.e2e.passed).toBe(1);
  });

  it('strictly refuses to create GitHub issues without human approval', async () => {
    const gh = new GitHubIssuesAdapter({ repo: 'org/repo' });
    const draft = gh.draftBugIssue({
      title: 'POST /api/orders returns 500 on VIP20',
      bodyMarkdown: 'Evidence...',
      confidence: 0.92,
      evidenceSummary: 'Contract and integration tests fail with 500'
    });
    expect(draft.approvedByHuman).toBe(false);
    await expect(gh.createApprovedIssue(draft)).rejects.toThrow(/human approval is strictly required/i);
  });
});
