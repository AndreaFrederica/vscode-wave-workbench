# SPDX-License-Identifier: MPL-2.0
set fast_period 4.0
create_clock -name sys_a -period $fast_period -waveform {0 2} [get_nets clk_a]
create_clock -name sys_b -period 6.0 [get_nets clk_b]
create_generated_clock -name sys_div -source [get_nets clk_a] \
    -master_clock [get_clocks sys_a] -divide_by 2 [get_nets dut/divided_clk]
set_clock_groups -asynchronous -group [get_clocks {sys_a sys_div}] \
    -group [get_clocks sys_b]
set_false_path -from [get_clocks sys_a] -through [get_nets dut/bridge_data] \
    -to [get_clocks sys_b]
