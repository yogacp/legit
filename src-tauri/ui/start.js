// Called by the app when the Legit server cannot start
window.legitFailed = (message) => {
  const status = document.getElementById('status');
  status.textContent = message;
  status.classList.add('failed');
  status.setAttribute('role', 'alert');
};
