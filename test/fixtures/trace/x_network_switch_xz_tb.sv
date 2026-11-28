`timescale 1ns/100ps
module x_network_switch_xz_tb;
  logic near_en = 0, far_en = 0;
  tri serial_net, middle, parallel_net, mixed_net, shared_net;
  tri bypass_net, unequal_net;
  tri unequal_mixed_net;
  wire serial_source = 1'b1;
  wire left_source = 1'b0, right_source = 1'b0;
  wire mixed_one = 1'b1, mixed_zero = 1'b0;
  wire shared_source = 1'b1;
  wire bypass_source = 1'b1, unequal_source = 1'b1;
  wire strong_one = 1'b1, pull_zero;
  assign (pull0, pull1) pull_zero = 1'b0;

  tranif1 #(2.3, 3.3) near_path(serial_net, middle, near_en);
  tranif1 #(2.3, 3.3) far_path(middle, serial_source, far_en);
  tranif1 #(2.3, 3.3) left_path(parallel_net, left_source, near_en);
  tranif1 #(2.3, 3.3) right_path(parallel_net, right_source, far_en);
  tranif1 #(2.3, 3.3) mixed_left(mixed_net, mixed_one, near_en);
  tranif1 #(2.3, 3.3) mixed_right(mixed_net, mixed_zero, far_en);
  tranif1 #(2.3, 3.3) shared_left(shared_net, shared_source, near_en);
  tranif1 #(2.3, 3.3) shared_right(shared_net, shared_source, far_en);
  tran bypass(bypass_net, bypass_source);
  tranif1 #(2.3, 3.3) bypass_optional(bypass_net, bypass_source, near_en);
  tranif1 #(2.3, 3.3) unequal_left(unequal_net, unequal_source, near_en);
  rtranif1 #(2.3, 3.3) unequal_right(unequal_net, unequal_source, far_en);
  tranif1 #(2.3, 3.3) strong_path(unequal_mixed_net, strong_one, near_en);
  tranif1 #(2.3, 3.3) pull_path(unequal_mixed_net, pull_zero, far_en);

  wire fixed_equal_net = 1'b0, equal_one = 1'b1;
  wire fixed_zero_net, fixed_one_net, optional_one = 1'b1, optional_zero = 1'b0;
  assign (pull0, pull1) fixed_zero_net = 1'b0, fixed_one_net = 1'b1;
  wire fixed_remote_net, fixed_remote_source, remote_one = 1'b1;
  assign (pull0, pull1) fixed_remote_source = 1'b0;
  tran remote_link(fixed_remote_net, fixed_remote_source);
  tranif1 #(2.3, 3.3) fixed_equal_path(fixed_equal_net, equal_one, near_en);
  tranif1 #(2.3, 3.3) fixed_zero_path(fixed_zero_net, optional_one, near_en);
  tranif1 #(2.3, 3.3) fixed_one_path(fixed_one_net, optional_zero, far_en);
  tranif1 #(2.3, 3.3) fixed_remote_path(fixed_remote_net, remote_one, near_en);

  wire fixed_masked_net = 1'b0, masked_one = 1'b1;
  wire fixed_same_net = 1'b0, same_zero = 1'b0;
  rtranif1 #(2.3, 3.3) fixed_masked_path(fixed_masked_net, masked_one, near_en);
  tranif1 #(2.3, 3.3) fixed_same_path(fixed_same_net, same_zero, near_en);

  logic contend = 0, extra_zero = 0;
  wire contention_net = 1'b0, contention_one, contention_source;
  assign contention_one = contend ? 1'b1 : 1'bz;
  assign contention_net = extra_zero ? 1'b0 : 1'bz;
  assign (pull0, pull1) contention_source = 1'b0;
  tran contention_link(contention_net, contention_one);
  tranif1 #(2.3, 3.3) contention_optional(contention_net, contention_source, near_en);

  wire mixed_contention_net, mixed_contention_source = 1'b0;
  assign (pull0, pull1) mixed_contention_net = 1'b0;
  assign (pull0, pull1) mixed_contention_net = contend ? 1'b1 : 1'bz;
  tranif1 #(2.3, 3.3) mixed_contention_optional(mixed_contention_net, mixed_contention_source, near_en);

  logic held_contend = 0;
  wire held_mixed_net, held_mixed_source = 1'b1;
  assign (pull0, pull1) held_mixed_net = 1'b1;
  assign (pull0, pull1) held_mixed_net = held_contend ? 1'b0 : 1'bz;
  tranif1 #(2.3, 3.3) held_mixed_optional(held_mixed_net, held_mixed_source, far_en);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_network_switch_xz_tb, "+all");
    #7 held_contend = 1;
    #3;
    if (!$test$plusargs("resistive_only")) near_en = 1'bx;
    if (!$test$plusargs("ordinary_only")) far_en = 1'bz;
    #4 contend = 1;
    #2 extra_zero = 1;
    #2 near_en = 0;
    far_en = 0;
    #5 $finish;
  end
endmodule
