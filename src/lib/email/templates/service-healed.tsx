import * as React from 'react';
import { Html, Head, Body, Container, Section, Text, Button, Hr, Preview, Tailwind, Img } from '@react-email/components';

export interface ServiceHealedEmailProps {
  serviceName: string;
  serviceUrl: string;
  projectName: string;
  failureReason: string;
  healMode: 'restart' | 'redeploy' | 'failed';
  failureCount: number;
  dashboardUrl: string;
}

export const ServiceHealedEmail = ({
  serviceName = 'my-service',
  serviceUrl = 'https://my-service.syncbay.app',
  projectName = 'My Project',
  failureReason = 'no answer within 8s',
  healMode = 'restart',
  failureCount = 2,
  dashboardUrl = 'https://syncbay.app/dashboard',
}: ServiceHealedEmailProps) => {
  const isCrashed = healMode === 'failed';
  const title = isCrashed ? 'Service Crashed' : 'Service Auto-Healed';
  const color = isCrashed ? 'text-red-400' : 'text-amber-400';
  const bgColor = isCrashed ? 'bg-red-950/30 border-red-900/50' : 'bg-amber-950/30 border-amber-900/50';

  return (
    <Html>
      <Head />
      <Preview>{`${title}: ${serviceName} in ${projectName}`}</Preview>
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
                <span className={color}>{title}</span>
              </Text>
              <Text className="text-[#a1a1aa] mb-4">
                Service <strong className="text-white">{serviceName}</strong> in project{' '}
                <strong className="text-white">{projectName}</strong>
              </Text>

              <Section className={`${bgColor} border rounded p-4 mb-6`}>
                <Text className="text-sm text-[#a1a1aa] m-0 mb-1">
                  Failed {failureCount} consecutive probe{failureCount !== 1 ? 's' : ''}
                </Text>
                <Text className="text-sm text-white m-0 font-medium">{failureReason}</Text>
              </Section>

              {!isCrashed ? (
                <Text className="text-[#a1a1aa] text-sm mb-6">
                  Syncbay automatically{' '}
                  <strong className="text-white">
                    {healMode === 'restart' ? 'restarted' : 'redeployed'}
                  </strong>{' '}
                  your service. It should be back online shortly.
                </Text>
              ) : (
                <Text className="text-red-300 text-sm mb-6">
                  The automatic recovery attempt failed. Your service may be offline. Please check the
                  deployment logs and restart it manually from the dashboard.
                </Text>
              )}

              <Section className="text-center mb-4">
                <Button
                  href={dashboardUrl}
                  className="bg-[#fafafa] text-[#09090b] font-medium px-6 py-3 rounded-md text-sm mr-3"
                >
                  View Deployment
                </Button>
                {!isCrashed && (
                  <Button
                    href={serviceUrl}
                    className="bg-[#27272a] text-white font-medium px-6 py-3 rounded-md text-sm border border-[#3f3f46]"
                  >
                    Open Service
                  </Button>
                )}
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
