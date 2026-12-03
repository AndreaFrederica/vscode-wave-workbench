// SPDX-License-Identifier: MPL-2.0

#include <stddef.h>
#include <vpi_user.h>

void write_q_delayed(void) {
    vpiHandle target = vpi_handle_by_name("vcs_external_vpi_delayed_tb.q", NULL);
    if (!target) return;
    s_vpi_value value = { .format = vpiHexStrVal, .value.str = "a5" };
    s_vpi_time delay = { .type = vpiSimTime, .high = 0, .low = 1 };
    vpi_put_value(target, &value, &delay, vpiTransportDelay);
    value.value.str = "5a";
    vpi_put_value(target, &value, &delay, vpiTransportDelay);
    vpi_free_object(target);
}
