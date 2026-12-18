import * as React from 'react';
import { Html, Head, Body, Container, Section, Text, Button, Hr, Preview, Tailwind, Img } from '@react-email/components';

export interface ErrorRateAlertEmailProps {
  serviceName: string;
  serviceUrl: string;
  projectName: string;
  errorRatePercent: number;
  requestCount: number;
  dashboardUrl: string;
}

export const ErrorRateAlertEmail = ({
  serviceName = 'my-service',
  serviceUrl = 'https://my-service.syncbay.app',
  projectName = 'My Project',
  errorRatePercent = 25,
  requestCount = 50,
  dashboardUrl = 'https://syncbay.app/dashboard',
}: ErrorRateAlertEmailProps) => {
  return (
    <Html>
      <Head />
      <Preview>{`High Error Rate: ${serviceName} is returning ${errorRatePercent}% errors`}</Preview>
      <Tailwind>
        <Body className="bg-[#09090b] text-[#fafafa] font-sans">
          <Container className="mx-auto p-4 max-w-2xl">
            <Section className="mt-8 mb-8 text-center">
              <Img
                src="https://syncbay.app/brand-logo.png"
                alt="Syncbay"
                width="220"
                height="59"
                className="mx-auto"
                style={{ margin: "0 auto", display: "block" }}
              />
            </Section>
            <Section className="bg-[#18181b] border border-[#27272a] rounded-lg p-8">
              <Text className="text-xl font-semibold mb-2 text-white">
                <span className="text-orange-400">High Error Rate Detected</span>
              </Text>
              <Text className="text-[#a1a1aa] mb-4">
                Service <strong className="text-white">{serviceName}</strong> in project{' '}
                <strong className="text-white">{projectName}</strong>
              </Text>

              <Section className="bg-orange-950/30 border border-orange-900/50 rounded p-4 mb-6">
                <Text className="text-sm text-[#a1a1aa] m-0 mb-1">
                  Error rate over the last 5 minutes
                </Text>
                <Text className="text-2xl font-bold text-orange-400 m-0">
                  {errorRatePercent}%
                </Text>
                <Text className="text-sm text-[#a1a1aa] m-0 mt-1">
                  across {requestCount.toLocaleString()} request{requestCount !== 1 ? 's' : ''}
                </Text>
              </Section>

              <Text className="text-[#a1a1aa] text-sm mb-6">
                Your service is responding with an unusually high number of 5xx errors or connection
                failures. The service is still online but may be degraded. Check your deployment logs
                and application health from the dashboard.
              </Text>

              <Section className="text-center mb-4">
                <Button
                  href={dashboardUrl}
                  className="bg-[#fafafa] text-[#09090b] font-medium px-6 py-3 rounded-md text-sm mr-3"
                >
                  View Dashboard
                </Button>
                <Button
                  href={serviceUrl}
                  className="bg-[#27272a] text-white font-medium px-6 py-3 rounded-md text-sm border border-[#3f3f46]"
                >
                  Open Service
                </Button>
              </Section>
            </Section>
            <Section className="mt-8 text-center">
              <Hr className="border-[#27272a] mb-6" />
              <Text className="text-[#71717a] text-xs">
                Syncbay · Built in Pakistan by MSNS-DEV
              </Text>
            </Section>
          </Container>
        </Body>
      </Tailwind>
    </Html>
  );
};
