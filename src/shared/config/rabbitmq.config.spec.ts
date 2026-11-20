import { validateRabbitMqConfig } from './rabbitmq.config';

describe('validateRabbitMqConfig', () => {
  it('returns the broker url', () => {
    const config = validateRabbitMqConfig({
      RABBITMQ_URL: 'amqp://rabbitmq:5672',
    });

    expect(config.url).toBe('amqp://rabbitmq:5672');
  });

  it.each([undefined, '', '   '])(
    'fails closed when RABBITMQ_URL is %j',
    (value) => {
      expect(() => validateRabbitMqConfig({ RABBITMQ_URL: value })).toThrow(
        'RABBITMQ_URL is required',
      );
    },
  );
});
