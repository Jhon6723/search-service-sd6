import * as amqp from 'amqplib';
import {
  ATTEMPT_HEADER,
  RETRY_QUEUE_HEADER,
} from '../indexer/infrastructure/amqp/amqp-retry.publisher';
import { AMQP_TOPOLOGY } from '../indexer/infrastructure/amqp/amqp.topology';
import {
  peekDlqMessages,
  redriveDlqMessages,
} from './dlq-admin';

function makeGetMessage(
  overrides: Partial<amqp.GetMessage> & {
    messageId?: string;
    jobId?: string;
    attempt?: number;
  } = {},
): amqp.GetMessage {
  const {
    messageId = 'msg-1',
    jobId = 'job-1',
    attempt = 4,
    ...rest
  } = overrides;

  return {
    content: Buffer.from(JSON.stringify({ job_id: jobId })),
    fields: {
      deliveryTag: 1,
      redelivered: false,
      exchange: AMQP_TOPOLOGY.deadLetterExchange,
      routingKey: AMQP_TOPOLOGY.deadLetterRoutingKey,
      messageCount: 0,
      ...rest.fields,
    },
    properties: {
      contentType: 'application/json',
      messageId,
      type: 'OcrCompleted',
      headers: { [ATTEMPT_HEADER]: attempt },
      ...rest.properties,
    },
    ...rest,
  } as amqp.GetMessage;
}

function makeFakeChannel(messages: amqp.GetMessage[]): {
  channel: amqp.Channel;
  getMock: jest.Mock;
  nackMock: jest.Mock;
  ackMock: jest.Mock;
} {
  const queue = [...messages];
  const getMock = jest.fn(async () => queue.shift() ?? false);
  const nackMock = jest.fn();
  const ackMock = jest.fn();

  return {
    channel: { get: getMock, nack: nackMock, ack: ackMock } as unknown as amqp.Channel,
    getMock,
    nackMock,
    ackMock,
  };
}

describe('peekDlqMessages', () => {
  it('reports messages and requeues them in reverse order', async () => {
    const first = makeGetMessage({ messageId: 'msg-1' });
    const second = makeGetMessage({ messageId: 'msg-2', attempt: 2 });
    const { channel, nackMock } = makeFakeChannel([first, second]);

    const result = await peekDlqMessages(channel, 10);

    expect(result).toEqual([
      {
        messageId: 'msg-1',
        jobId: 'job-1',
        attempt: 4,
        redelivered: false,
        routingKey: AMQP_TOPOLOGY.deadLetterRoutingKey,
      },
      {
        messageId: 'msg-2',
        jobId: 'job-1',
        attempt: 2,
        redelivered: false,
        routingKey: AMQP_TOPOLOGY.deadLetterRoutingKey,
      },
    ]);
    expect(nackMock).toHaveBeenNthCalledWith(1, second, false, true);
    expect(nackMock).toHaveBeenNthCalledWith(2, first, false, true);
  });

  it('reports a jobId null when the body is not parseable', async () => {
    const broken = makeGetMessage({});
    broken.content = Buffer.from('not-json');
    const { channel } = makeFakeChannel([broken]);

    const result = await peekDlqMessages(channel, 10);

    expect(result[0].jobId).toBeNull();
  });
});

describe('redriveDlqMessages', () => {
  it('moves messages to the retry queue with a fresh attempt budget and acks them', async () => {
    const first = makeGetMessage({ messageId: 'msg-1' });
    const queue = [first];
    const published: Array<{ queue: string; content: Buffer; options: amqp.Options.Publish }> = [];
    const ackMock = jest.fn();
    const getMock = jest.fn(async () => queue.shift() ?? false);
    const channel = {
      get: getMock,
      ack: ackMock,
      sendToQueue: jest.fn(
        (
          queue: string,
          content: Buffer,
          options: amqp.Options.Publish,
          callback: (error?: Error) => void,
        ) => {
          published.push({ queue, content, options });
          callback();
          return true;
        },
      ),
    } as unknown as amqp.ConfirmChannel;

    const moved = await redriveDlqMessages(channel, 10);

    expect(moved).toHaveLength(1);
    expect(published).toHaveLength(1);
    expect(published[0].queue).toBe(AMQP_TOPOLOGY.retryQueue);
    expect(published[0].options.messageId).toBe('msg-1');
    expect(published[0].options.type).toBe('OcrCompleted');
    expect(published[0].options.headers).toMatchObject({
      [ATTEMPT_HEADER]: 1,
      [RETRY_QUEUE_HEADER]: AMQP_TOPOLOGY.retryQueue,
    });
    expect(ackMock).toHaveBeenCalledWith(first);
  });

  it('stops when the DLQ is empty', async () => {
    const { channel } = makeFakeChannel([]);
    const confirmChannel = channel as unknown as amqp.ConfirmChannel;

    await expect(redriveDlqMessages(confirmChannel, 10)).resolves.toEqual([]);
  });
});
