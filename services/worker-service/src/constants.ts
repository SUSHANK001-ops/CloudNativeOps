/** Constants that are safe to import without loading and validating the environment. */
export const SERVICE_NAME = 'worker-service';
export const SERVICE_VERSION = process.env.APP_VERSION ?? '1.0.0';
