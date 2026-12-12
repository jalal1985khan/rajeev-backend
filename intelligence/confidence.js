'use strict';
// Two-sided Wilson interval for an observed proportion.
function interval(hits,n,z=1.95996398454) {
  if (!Number.isInteger(hits)||!Number.isInteger(n)||hits<0||hits>n||!(z>0)) throw Error('Invalid sample');
  if (!n) return null;
  const p=hits/n, d=1+z*z/n, center=(p+z*z/(2*n))/d;
  const radius=z*Math.sqrt((p*(1-p)+z*z/(4*n))/n)/d;
  return [Math.max(0,center-radius),Math.min(1,center+radius)];
}
module.exports={interval};
