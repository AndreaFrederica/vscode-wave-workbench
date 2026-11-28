// SPDX-License-Identifier: MPL-2.0

module vcs_fsdb_class_real_tb;
  timeunit 1ns;
  timeprecision 1ns;
  class item;
    real gain;
    shortreal level;
  endclass
  item obj;
  bit heartbeat;
  initial begin
    obj = new;
    obj.gain = -0.12345678901234567;
    obj.level = 0.125;
    #3;
    obj.gain = 1.2345678901234567;
    obj.gain = -1.2345678901234567;
    obj.level = 0.5;
    heartbeat = 1;
    #2;
    obj.gain = 0.375;
    obj.level = 0.625;
    #2 $finish;
  end
endmodule
