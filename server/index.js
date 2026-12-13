import authService from './auth-service.js';
import notificationService from './notification-service.js';
import workflowService from './workflow-service.js';

const AUTH_PORT = process.env.AUTH_SERVICE_PORT || 5170;
const NOTIFICATION_PORT = process.env.NOTIFICATION_SERVICE_PORT || 5180;
const WORKFLOW_PORT = process.env.WORKFLOW_SERVICE_PORT || 5190;

// Start all services
async function startServices() {
  try {
    // Start auth service
    const host = process.env.SERVICE_HOST || '127.0.0.1';

    // These internal services bind to loopback by default. Set SERVICE_HOST explicitly
    // only when a protected reverse proxy / private network is configured.
    authService.listen(AUTH_PORT, host, () => {
      console.log(`✅ Auth service listening on ${host}:${AUTH_PORT}`);
    });

    notificationService.listen(NOTIFICATION_PORT, host, () => {
      console.log(`✅ Notification service listening on ${host}:${NOTIFICATION_PORT}`);
    });

    workflowService.listen(WORKFLOW_PORT, host, () => {
      console.log(`✅ Workflow service listening on ${host}:${WORKFLOW_PORT}`);
    });

    console.log('\n🎉 All services started successfully!\n');
  } catch (error) {
    console.error('❌ Error starting services:', error);
    process.exit(1);
  }
}

startServices();
