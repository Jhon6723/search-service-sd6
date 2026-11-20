const port = process.env.PORT || '3000';
const url = `http://127.0.0.1:${port}/v1/health`;

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 2500);

fetch(url, { signal: controller.signal })
  .then(async (response) => {
    if (response.status !== 200) {
      throw new Error(`health endpoint returned HTTP ${response.status}`);
    }

    const body = await response.json();
    if (body.status !== 'ok') {
      throw new Error(`health endpoint returned status ${JSON.stringify(body.status)}`);
    }
  })
  .catch((error) => {
    console.error(`Search API healthcheck failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => clearTimeout(timer));
