// SPDX-License-Identifier: MPL-2.0

module vcs_fsdb_class_objects_tb;
  timeunit 1ns;
  timeprecision 1ns;
  class tag;
    logic [7:0] code;
    string title;
    function new(int initial_code); code = initial_code; title = "initial"; endfunction
  endclass
  tag a, b;
  logic heartbeat = 0;
  initial begin
    a = new(16);
    b = new(32);
    #3;
    a.code = 17;
    a.code = 18;
    a.title = "first";
    b.code = 33;
    heartbeat = 1;
    #2;
    a.code = 22;
    b.code = 44;
    b.title = "second";
    heartbeat = 0;
    #3 $finish;
  end
endmodule
