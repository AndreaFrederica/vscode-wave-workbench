// SPDX-License-Identifier: MPL-2.0

module vcs_collection_escaped_real_tb;
  timeunit 1ns;
  timeprecision 1ns;
  typedef struct { int count; real gain; shortreal fraction; logic [3:0] state; string label; } measurements;
  class entry;
    measurements sample;
    function new(real gain);
      sample = '{2, gain, 0.125, 4'b01xz, "label with \"quote\" and \\slash"};
    endfunction
  endclass
  entry slots[string];
  bit marker;
  initial begin
    slots["a\"b"] = new(-0.12345678901234567);
    #3;
    slots["a\"b"].sample.gain = 1.2345678901234567;
    slots["a\"b"].sample.gain = -1.2345678901234567;
    slots["a\"b"].sample.fraction = 0.625;
    slots.delete("a\"b");
    marker = 1;
    #2;
    slots["a\"b"] = new(0.375);
    marker = 0;
    #2 $finish;
  end
endmodule
